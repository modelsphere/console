package server

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/pluginregistry"
	"github.com/modelsphere/console/internal/router"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

func TestManagedInferenceStreamingAndProxyBoundaries(t *testing.T) {
	cancelled := make(chan struct{}, 1)
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Session-Id") != "conversation" {
			t.Error("lost the client's session ID")
		}
		w.Header().Set("Content-Type", "text/event-stream")
		_, _ = io.WriteString(w, "data: first\n\n")
		w.(http.Flusher).Flush()
		<-r.Context().Done()
		cancelled <- struct{}{}
	}))
	t.Cleanup(gateway.Close)

	s := fleetTestServerWithGateway(t, nil, gateway.URL)
	target, _ := url.Parse(gateway.URL)
	entry := registeredEntry(t, target)
	route := entry.Routes[0]
	route.Spec.Matcher.Path = "/api/alternate-gateway/*"
	entry.Routes = []pluginregistry.Route{route}
	route.Spec.Matcher.Path = "/v1/*"
	route.Spec.Directives.SkipAuthentication = true
	entry.Routes = append(entry.Routes, route)
	s.SetPluginRegistry(&staticPluginRegistry{entries: []*pluginregistry.Entry{entry}})
	a, h := s.fleetAccess, s.Handler()
	bob := login(t, h, "bob", "bob-pw")
	allowFleetUse(t, s, "bob", "fast")
	k := issueManagedFleetKey(t, h, bob, "stream", "fleet-uid")
	publishManagedKey(t, a, "bob-uid", k)
	for _, path := range []string{"/api/alternate-gateway/v1/models", routerAPIPrefix + "/routes", routerAPIPrefix + "/route-options"} {
		requireKeyStatus(t, do(h, "GET", path, bob, ""), 403)
	}
	for _, tt := range []struct{ path, body, contentType, route string }{
		{"/v1/chat/completions", `{"model":"fast-model"}`, "application/json", "fast"},
		{"/v1/chat/completions", `{"model":"fast-model","model":"unknown"}`, "application/json", ""},
		{"/v1/chat/completions", `{"model":"fast-model","Model":"unknown"}`, "application/json", ""},
		{"/v1/chat/completions", `{"messages":[]}`, "application/json", ""},
		{"/v1/chat/completions", `{"model":"fast-model"}`, "multipart/form-data", ""},
		{"/v1/chat/completions?model=unknown", `{"model":"fast-model"}`, "application/json", ""},
	} {
		req := httptest.NewRequest("POST", tt.path, strings.NewReader(tt.body))
		req.Header.Set("Authorization", "Bearer "+k.Value)
		req.Header.Set("Content-Type", tt.contentType)
		if tt.route != "" {
			req.Header.Set(router.RouteHeader, tt.route)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		requireKeyStatus(t, rec, 400)
	}

	console := httptest.NewServer(h)
	t.Cleanup(console.Close)
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, "POST", console.URL+"/v1/chat/completions", strings.NewReader(`{"model":"fast-model","stream":true}`))
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+k.Value)
	req.Header.Set("X-Session-Id", "conversation")
	response, err := console.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()
	line, err := bufio.NewReader(response.Body).ReadString('\n')
	if err != nil || line != "data: first\n" || response.StatusCode != 200 {
		t.Fatalf("stream response = %d %q (%v)", response.StatusCode, line, err)
	}
	requireKeyStatus(t, do(h, "DELETE", selfKeyPath+"/"+k.ID, bob, ""), 204)
	requireKeyStatus(t, do(h, "GET", "/v1/models", k.Value, ""), 401)
	requireKeyStatus(t, do(h, "GET", "/v1/models/fast-model", bob, ""), 401)
	select {
	case <-cancelled:
		t.Fatal("Key revocation interrupted an established stream")
	default:
	}
	cancel()
	select {
	case <-cancelled:
	case <-time.After(3 * time.Second):
		t.Fatal("gateway did not observe client cancellation")
	}

	k = issueManagedFleetKey(t, h, bob, "next", "fleet-uid")
	publishManagedKey(t, a, "bob-uid", k)
	consumer, err := a.consumers.Get(t.Context(), a.consumerName(k.ID), meta.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if err := unstructured.SetNestedSlice(consumer.Object, []any{map[string]any{"name": "fast-model", "fleet": "fast", "accepted": false, "reason": "BindingConflict"}}, "status", "models"); err != nil {
		t.Fatal(err)
	}
	if _, err = a.consumers.UpdateStatus(t.Context(), consumer, meta.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	requireKeyStatus(t, do(h, "POST", "/v1/chat/completions", k.Value, `{"model":"fast-model"}`), 403)
	publishManagedKey(t, a, "bob-uid", k)
	gateway.Close()
	requireKeyStatus(t, do(h, "POST", "/v1/chat/completions", k.Value, `{"model":"fast-model"}`), 502)
}

func issueManagedFleetKey(t *testing.T, h http.Handler, token, name string, ids ...string) createdKey {
	t.Helper()
	if ids == nil {
		ids = []string{}
	}
	body, _ := json.Marshal(map[string]any{"name": name, "fleetUIDs": ids})
	rec := postFleetKey(h, token, "issue-"+name, string(body))
	requireKeyStatus(t, rec, 201)
	var k createdKey
	if err := json.Unmarshal(rec.Body.Bytes(), &k); err != nil || k.ID == "" || k.Value == "" {
		t.Fatal("missing once-issued value")
	}
	return k
}

func publishManagedKey(t *testing.T, a *fleetAccessService, ownerUID string, k createdKey) {
	t.Helper()
	ctx := t.Context()
	key, err := a.s.keyStore.GetActiveOwned(ctx, router.KeyOwner{UID: ownerUID, SiteID: a.site.Site}, k.ID)
	if err != nil {
		t.Fatal(err)
	}
	c, err := a.getKeyConsumer(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	bindings, err := consumerBindings(c)
	if err != nil {
		t.Fatal(err)
	}
	rows := []any{}
	for _, b := range bindings {
		rows = append(rows, map[string]any{"name": b.Name, "fleet": b.Fleet, "accepted": true})
	}
	c.Object["status"] = map[string]any{"observedGeneration": c.GetGeneration(), "consumerName": c.GetName(), "appliedGatewayNamespace": a.site.GatewayNamespace, "conditions": []any{condition("Programmed", c.GetGeneration())}, "models": rows}
	if _, err := a.consumers.UpdateStatus(ctx, c, meta.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
}

func TestManagedInferenceUsesSelectedKeyAcrossReplicas(t *testing.T) {
	var calls []string
	gateway := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Cookie") != "" || r.Header.Get("X-ModelSphere-Key-ID") != "" || r.Header.Get("X-Mse-Consumer") != "" {
			t.Error("forwarded user session or route selector")
		}
		var body struct{ Model string }
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Error(err)
		}
		calls = append(calls, r.Header.Get("Authorization")+" "+body.Model)
		w.WriteHeader(200)
	}))
	defer gateway.Close()
	s := fleetTestServerWithGateway(t, nil, gateway.URL)
	allowFleetUse(t, s, "bob", "fast", "deep")
	h := s.Handler()
	peer := New(s.cfg, s.kube, s.log, s.version)
	peer.SetIAM(s.store, s.signer, s.authn, s.authz)
	peer.EnableRouter(router.NewStore(s.kube, "console", "console-api-keys", s.log))
	p := peer.Handler()
	fast, err := s.fleetAccess.getFleet(t.Context(), "fast", "fleet-uid")
	if err != nil {
		t.Fatal(err)
	}
	deep := fast.DeepCopy()
	deep.SetName("deep")
	deep.SetUID("uid-deep")
	deep.Object["spec"] = map[string]any{}
	if _, err = s.fleetAccess.fleets.Create(t.Context(), deep, meta.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	bob := login(t, h, "bob", "bob-pw")
	admin := login(t, h, "admin", "admin-pw")
	k1 := issueManagedFleetKey(t, h, bob, "support", "fleet-uid")
	k2 := issueManagedFleetKey(t, h, bob, "evaluation", "uid-deep")
	post := func(h http.Handler, bearer, model string, status int) {
		t.Helper()
		requireKeyStatus(t, do(h, "POST", "/v1/chat/completions", bearer, `{"model":"`+model+`"}`), status)
	}
	selected := func(h http.Handler, session, id, bearer, model string, status int) {
		t.Helper()
		req := httptest.NewRequest("POST", "/v1/chat/completions", strings.NewReader(`{"model":"`+model+`"}`))
		req.AddCookie(&http.Cookie{Name: "token", Value: session})
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-ModelSphere-Key-ID", id)
		req.Header.Set("X-Mse-Consumer", "untrusted")
		if bearer != "" {
			req.Header.Set("Authorization", "Bearer "+bearer)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		requireKeyStatus(t, rec, status)
	}
	post(p, k1.Value, "fast-model", 503)
	publishManagedKey(t, s.fleetAccess, "bob-uid", k1)
	publishManagedKey(t, s.fleetAccess, "bob-uid", k2)
	for _, replica := range []http.Handler{h, p} {
		post(replica, k1.Value, "deep", 403)
		post(replica, k2.Value, "fast-model", 403)
		models := do(replica, "GET", "/v1/models", k1.Value, "")
		requireKeyStatus(t, models, 200)
		var discovery struct{ Data []struct{ ID string } }
		if err := json.Unmarshal(models.Body.Bytes(), &discovery); err != nil || len(discovery.Data) != 1 || discovery.Data[0].ID != "fast-model" {
			t.Fatal("incorrect model discovery for selected key")
		}

		selected(replica, admin, k1.ID, "", "fast-model", 401)
		selected(replica, bob, "", "", "fast-model", 401)
		selected(replica, bob, k1.ID, "bad", "fast-model", 401)
	}
	post(p, k1.Value, "fast-model", 200)
	selected(h, bob, k2.ID, "", "deep", 200)
	selected(h, bob, k2.ID, k1.Value, "deep", 403)
	rec := do(h, "GET", selfKeyPath+"/"+k1.ID, bob, "")
	requireKeyStatus(t, rec, 200)
	var v struct{ Revision uint64 }
	if err := json.Unmarshal(rec.Body.Bytes(), &v); err != nil {
		t.Fatal(err)
	}
	requireKeyStatus(t, patchSelfKey(p, bob, k1.ID, fmt.Sprintf(`"%d"`, v.Revision), `{"fleetUIDs":["uid-deep"]}`), 200)
	post(p, k1.Value, "fast-model", 403)
	post(p, k1.Value, "deep", 503)
	publishManagedKey(t, s.fleetAccess, "bob-uid", k1)
	post(h, k1.Value, "deep", 200)
	requireKeyStatus(t, do(p, "DELETE", selfKeyPath+"/"+k1.ID, bob, ""), 204)
	post(h, k1.Value, "deep", 401)
	selected(p, bob, k1.ID, "", "deep", 401)
	post(p, k2.Value, "deep", 200)
	if want := []string{"Bearer " + k1.Value + " fast-model", "Bearer " + k2.Value + " deep", "Bearer " + k1.Value + " deep", "Bearer " + k2.Value + " deep"}; !slices.Equal(want, calls) {
		t.Fatal("unexpected consumer or upstream request count")
	}
	user, err := s.store.GetUser(t.Context(), "bob")
	if err != nil {
		t.Fatal(err)
	}
	user.Status.State = iam.UserDisabled
	if _, err := s.store.UpdateUser(t.Context(), user); err != nil {
		t.Fatal(err)
	}
	post(p, k2.Value, "deep", 401)
}
