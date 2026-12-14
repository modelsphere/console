package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	ktest "k8s.io/client-go/testing"
)

const selfKeyPath = routerAPIPrefix + "/me/apikeys"

func selfKeyServer(t *testing.T) *Server {
	t.Helper()
	cfg := &config.Config{
		Backends: []config.Backend{{Name: "llm", Prefix: "/api/llm", URL: "http://gateway.invalid"}},
		Router:   config.Router{Secret: "console/console-api-keys", Backend: "llm", SelfAPIKeysSite: "site-a"},
	}
	s := testServerWithConfig(t, cfg)
	for _, name := range []string{"admin", "bob"} {
		user, err := s.store.GetUser(t.Context(), name)
		if err != nil {
			t.Fatal(err)
		}
		user.UID = types.UID(name + "-uid")
		if _, err := s.store.UpdateUser(t.Context(), user); err != nil {
			t.Fatal(err)
		}
	}
	keys := router.NewStore(s.kube, "console", "console-api-keys", s.log)
	if err := keys.RetireLegacyKeys(t.Context(), "site-a"); err != nil {
		t.Fatal(err)
	}
	s.EnableRouter(keys)
	return s
}

func allowSelfKeys(t *testing.T, s *Server, user string, verbs ...string) {
	t.Helper()
	role, err := s.store.CreateRole(t.Context(), &iam.IAMRole{
		ObjectMeta: metav1.ObjectMeta{Name: "self-key-manager"},
		Spec:       iam.IAMRoleSpec{Rules: []rbacv1.PolicyRule{{APIGroups: []string{iam.Group}, Resources: []string{"selfapikeys"}, Verbs: verbs}}},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.store.CreateRoleBinding(t.Context(), &iam.IAMRoleBinding{
		ObjectMeta: metav1.ObjectMeta{Name: "self-key-manager-" + user},
		Spec: iam.IAMRoleBindingSpec{
			RoleRef:  rbacv1.RoleRef{Name: role.Name},
			Subjects: []rbacv1.Subject{{Kind: rbacv1.UserKind, Name: user}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
}

func patchSelfKey(h http.Handler, token, id, etag, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("PATCH", selfKeyPath+"/"+id, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	if etag != "" {
		req.Header.Set("If-Match", etag)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func requireKeyStatus(t *testing.T, rec *httptest.ResponseRecorder, want int) {
	t.Helper()
	if rec.Code != want {
		t.Fatalf("status %d, want %d: %s", rec.Code, want, rec.Body.String())
	}
}

func postFleetKey(h http.Handler, token, requestID, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest("POST", selfKeyPath, strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Idempotency-Key", requestID)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestSelfAPIKeyLifecycle(t *testing.T) {
	s := fleetTestServerWithGateway(t, nil, "http://gateway.invalid")
	h := s.Handler()
	admin, bob := login(t, h, "admin", "admin-pw"), login(t, h, "bob", "bob-pw")
	opts := do(h, "GET", selfKeyPath+"/scope-options", admin, "")
	requireKeyStatus(t, opts, 200)
	if !strings.Contains(opts.Body.String(), `"defaultName": "fast-model"`) {
		t.Fatalf("missing Fleet: %s", opts.Body)
	}
	expect := func(rec *httptest.ResponseRecorder, status int) { t.Helper(); requireKeyStatus(t, rec, status) }
	expect(postFleetKey(h, admin, "a", `{"name":"ci","models":["fast-model"]}`), 400)
	expect(postFleetKey(h, admin, "a", `{"name":"ci"}`), 422)
	expect(postFleetKey(h, admin, "a", `{"name":"ci","fleetUIDs":["fleet-uid","fleet-uid"]}`), 422)
	expect(postFleetKey(h, admin, "a", `{"name":"ci","fleetUIDs":["unavailable"]}`), 403)
	expect(postFleetKey(h, admin, "", `{"name":"ci","fleetUIDs":[]}`), 400)
	expect(postFleetKey(h, bob, "a", `{"name":"ci","fleetUIDs":["fleet-uid"]}`), 403)
	first := `{"name":"ci","fleetUIDs":["fleet-uid"],"expiresInDays":7}`
	rec := postFleetKey(h, admin, "issue-1", first)
	expect(rec, 201)
	if rec.Header().Get("ETag") != `"1"` || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("bad creation metadata %v", rec.Header())
	}
	var k1, k2 createdKey
	if err := json.Unmarshal(rec.Body.Bytes(), &k1); err != nil || k1.Value == "" || k1.ExpiresAt == nil {
		t.Fatal("missing one-time credential or expiry")
	}
	replay := postFleetKey(h, admin, "issue-1", first)
	expect(replay, 200)
	if strings.Contains(replay.Body.String(), k1.Value) || !strings.Contains(replay.Body.String(), k1.ID) {
		t.Fatal("duplicate issuance replayed the secret or changed the Key ID")
	}
	expect(postFleetKey(h, admin, "issue-1", `{"name":"ci","fleetUIDs":[]}`), 409)
	rec = postFleetKey(h, admin, "issue-2", `{"name":"eval","fleetUIDs":[]}`)
	expect(rec, 201)
	if err := json.Unmarshal(rec.Body.Bytes(), &k2); err != nil || k2.ID == k1.ID || k2.Value == "" {
		t.Fatal("second key not independently issued")
	}
	read := func(value string) router.Key {
		t.Helper()
		key, err := s.keyStore.Verify(t.Context(), value)
		if err != nil {
			t.Fatal(err)
		}
		return key
	}
	key1, key2 := read(k1.Value), read(k2.Value)
	if key1.ConsumerUID == "" || key1.ConsumerUID == key2.ConsumerUID {
		t.Fatal("consumers are not independent")
	}
	expect(do(h, "GET", selfKeyPath+"/"+k1.ID, bob, ""), 404)
	expect(patchSelfKey(h, bob, k1.ID, `"1"`, `{"fleetUIDs":[]}`), 404)
	expect(do(h, "DELETE", selfKeyPath+"/"+k1.ID, bob, ""), 404)
	expect(patchSelfKey(h, admin, k1.ID, "", `{"fleetUIDs":[]}`), 428)
	expect(patchSelfKey(h, admin, k1.ID, `"1"`, `{"fleetUIDs":["unavailable"]}`), 403)
	invocation := do(h, "GET", routerAPIPrefix+"/me/model-access?fleetUID=fleet-uid", admin, "")
	expect(invocation, 200)
	if !strings.Contains(invocation.Body.String(), "fast-model") || strings.Contains(invocation.Body.String(), k1.Value) {
		t.Fatal("unsafe invocation hints")
	}
	update := patchSelfKey(h, admin, k1.ID, `"1"`, `{"fleetUIDs":[]}`)
	expect(update, 200)
	if update.Header().Get("ETag") != `"2"` || !strings.Contains(update.Body.String(), `"fleetUIDs": []`) {
		t.Fatalf("incorrect replacement %s", update.Body)
	}
	expect(patchSelfKey(h, admin, k1.ID, `"1"`, `{"fleetUIDs":["fleet-uid"]}`), 412)
	expect(patchSelfKey(h, admin, k1.ID, `"2"`, `{"fleetUIDs":["fleet-uid"]}`), 200)
	if read(k1.Value).ConsumerUID != key1.ConsumerUID {
		t.Fatal("scope change replaced the credential or consumer")
	}
	detail := do(h, "GET", selfKeyPath+"/"+k2.ID, admin, "")
	expect(detail, 200)
	if !strings.Contains(detail.Body.String(), `"fleetUIDs": []`) || strings.Contains(detail.Body.String(), `"value"`) {
		t.Fatal("second key scope changed or secret leaked")
	}
	expect(do(h, "DELETE", selfKeyPath+"/"+k1.ID, admin, ""), 204)
	if _, err := s.keyStore.Verify(t.Context(), k1.Value); !errors.Is(err, router.ErrInvalid) {
		t.Fatal("deleted key remains usable")
	}
	list := do(h, "GET", selfKeyPath, admin, "")
	expect(list, 200)
	if strings.Contains(list.Body.String(), k1.ID) || !strings.Contains(list.Body.String(), k2.ID) || strings.Contains(list.Body.String(), k2.Value) {
		t.Fatal("wrong remaining credentials")
	}
	read(k2.Value)
}

func TestModelAccessListsOnlyServingKeys(t *testing.T) {
	s := fleetTestServerWithGateway(t, nil, "http://gateway.invalid")
	a, ctx, h := s.fleetAccess, t.Context(), s.Handler()
	admin := login(t, h, "admin", "admin-pw")
	key := issueManagedFleetKey(t, h, admin, "serving", "fleet-uid")
	path := routerAPIPrefix + "/me/model-access?fleetUID=fleet-uid"
	check := func(want bool) {
		t.Helper()
		rec := do(h, "GET", path, admin, "")
		requireKeyStatus(t, rec, 200)
		var response struct {
			Keys []struct {
				ID string `json:"id"`
			} `json:"keys"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if got := len(response.Keys) == 1 && response.Keys[0].ID == key.ID; got != want {
			t.Fatalf("model access keys = %+v, want key visible: %v", response.Keys, want)
		}
	}

	// Controller acceptance is reflected in key management but two of three
	// gateways have confirmed the binding, so invocation must not advertise it.
	publishManagedKey(t, a, "admin-uid", key, 2)
	managed, err := s.keyStore.GetActiveOwned(ctx, router.KeyOwner{UID: "admin-uid", SiteID: "site-a"}, key.ID)
	if err != nil {
		t.Fatal(err)
	}
	scope, err := a.KeyScope(ctx, managed)
	if err != nil || len(scope.Fleets) != 1 || scope.Fleets[0].State != "effective" {
		t.Fatalf("authorization should be synchronized: %+v %v", scope, err)
	}
	check(false)
	publishManagedKey(t, a, "admin-uid", key, 3)
	check(true)

	fleet, err := a.getFleet(ctx, "fast", "fleet-uid")
	if err != nil {
		t.Fatal(err)
	}
	fleet.Object["status"] = map[string]any{
		"observedGeneration": fleet.GetGeneration(),
		"conditions":         []any{map[string]any{"type": "Ready", "status": "False", "observedGeneration": fleet.GetGeneration()}},
	}
	if _, err := a.fleets.UpdateStatus(ctx, fleet, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	check(false)
	scope, err = a.KeyScope(ctx, managed)
	if err != nil || len(scope.Fleets) != 1 || scope.Fleets[0].State != "effective" {
		t.Fatalf("unready Fleet should not change authorization synchronization: %+v %v", scope, err)
	}
}

func TestSelfAPIKeysRequireLiveUIDAndPermission(t *testing.T) {
	s := selfKeyServer(t)
	h := s.Handler()
	bob := login(t, h, "bob", "bob-pw")
	requireKeyStatus(t, do(h, "GET", selfKeyPath, "", ""), 401)
	requireKeyStatus(t, do(h, "GET", selfKeyPath, bob, ""), 403)
	allowSelfKeys(t, s, "bob", "list")
	requireKeyStatus(t, do(h, "GET", selfKeyPath, bob, ""), 200)
	requireKeyStatus(t, do(h, "POST", selfKeyPath, bob, `{"name":"ci"}`), 403)
	requireKeyStatus(t, do(h, "GET", routerAPIPrefix+"/me/model-access", bob, ""), 503)

	user, err := s.store.GetUser(t.Context(), "bob")
	if err != nil {
		t.Fatal(err)
	}
	oldSession, err := iam.NewSigner("https://issuer.test", "secret", time.Hour).Mint(&iam.User{ObjectMeta: metav1.ObjectMeta{Name: user.Name}})
	if err != nil {
		t.Fatal(err)
	}
	requireKeyStatus(t, do(h, "GET", selfKeyPath, oldSession.AccessToken, ""), 401)

	user.Status.State = iam.UserDisabled
	if _, err := s.store.UpdateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	requireKeyStatus(t, do(h, "GET", selfKeyPath, bob, ""), 401)

	user.Status.State = iam.UserActive
	user.UID = "replacement-uid"
	if err := s.store.DeleteUser(t.Context(), "bob"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.store.CreateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	requireKeyStatus(t, do(h, "GET", selfKeyPath, bob, ""), 401)
	requireKeyStatus(t, do(h, "GET", selfKeyPath, login(t, h, "bob", "bob-pw"), ""), 200)
}

func TestSelfAPIKeyProvisionFailureCleansPartialSecret(t *testing.T) {
	s := fleetTestServerWithGateway(t, nil, "http://gateway.invalid")
	h := s.Handler()
	admin := login(t, h, "admin", "admin-pw")
	dyn := s.kube.Dynamic().(*dynamicfake.FakeDynamicClient)
	dyn.PrependReactor("create", "apiconsumers", func(action ktest.Action) (bool, runtime.Object, error) {
		return true, nil, errors.New("simulated CRD rejection")
	})
	rec := postFleetKey(h, admin, "fail", "{\"name\":\"interrupted\",\"fleetUIDs\":[\"fleet-uid\"]}")
	requireKeyStatus(t, rec, 503)
	ctx := t.Context()
	secrets := s.kube.Typed().CoreV1().Secrets(s.fleetAccess.site.Namespace)
	items, err := secrets.List(ctx, metav1.ListOptions{})
	if err != nil || len(items.Items) != 1 {
		t.Fatal("setup did not interrupt creation after the credential Secret was saved")
	}
	secret := items.Items[0]
	value := string(secret.Data["key"])
	if value == "" || strings.Contains(rec.Body.String(), value) {
		t.Fatal("wrong failure response")
	}
	if _, err := s.keyStore.Verify(ctx, value); !errors.Is(err, router.ErrInvalid) {
		t.Fatal("partially provisioned key authenticated")
	}
	if listed := do(h, "GET", selfKeyPath, admin, ""); listed.Code != 200 || strings.Contains(listed.Body.String(), "interrupted") {
		t.Fatal("failed creation remained in usable key list")
	}
	// Simulate recovery on a new replica after the in-flight creation deadline.
	data, rv, err := s.kube.SecretVersioned(ctx, "console", "console-api-keys")
	if err != nil {
		t.Fatal(err)
	}
	id, _, ok := router.Parse(value)
	if !ok {
		t.Fatal("invalid test credential")
	}
	var record router.Key
	if err := json.Unmarshal(data[id], &record); err != nil || record.State != router.KeyDeleting {
		t.Fatal("missing durable cleanup record")
	}
	record.CreatedAt = time.Now().Add(-3 * time.Minute)
	data[id], err = json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.kube.WriteSecret(ctx, "console", "console-api-keys", data, false, rv); err != nil {
		t.Fatal(err)
	}
	s.fleetAccess.gatewayCheck = func(context.Context) ([]gatewayReplicaConfig, error) { return []gatewayReplicaConfig{{}}, nil }
	peer := router.NewStore(s.kube, "console", "console-api-keys", s.log)
	if err := peer.CleanManagedKeys(ctx, "site-a", s.fleetAccess, func(context.Context, router.Key) (bool, error) { return true, nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := secrets.Get(ctx, secret.Name, metav1.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatal("abandoned Secret was not removed")
	}
	retry := postFleetKey(h, admin, "fail", `{"name":"interrupted","fleetUIDs":["fleet-uid"]}`)
	requireKeyStatus(t, retry, 200)
	if !strings.Contains(retry.Body.String(), id) || strings.Contains(retry.Body.String(), value) {
		t.Fatal("retry created a new key or replayed its secret")
	}
}
