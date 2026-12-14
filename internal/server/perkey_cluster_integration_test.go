package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
	corev1 "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/uuid"
	"k8s.io/client-go/tools/clientcmd"
)

// Run with a disposable kind-ms-perkey-* context containing the IAM, ModelFleet and model-binding APIConsumer CRDs.
// The API server, typed/dynamic clients, IAM and Key store are real. The gateway withdrawal observation is a fixture.
func TestPerKeyIsolatedKind(t *testing.T) {
	if os.Getenv("MODELSPHERE_PERKEY_TEST_KUBECONFIG") == "" {
		t.Skip("set MODELSPHERE_PERKEY_TEST_KUBECONFIG to a disposable kind kubeconfig")
	}
	kube := dedicatedPerKeyKube(t)
	ctx := t.Context()
	s, ns, user, password := newPerKeyKindServer(t, kube, config.FleetAccess{Site: "kind-test", GatewayNamespace: "higress-system", GatewayURL: "http://gateway.invalid", PublicBaseURL: "https://console.example/v1"}, []string{"qwen-prod", "eval"})
	keys := s.keyStore
	createFleet := func(name, defaultName string) string {
		t.Helper()
		spec := map[string]any{"members": []any{map[string]any{"name": "member", "hardware": map[string]any{"vendor": "test", "model": "test"}, "backend": map[string]any{"modelRouteRef": "test", "serviceRef": ns.Name + "/test"}}}}
		if defaultName != "" {
			spec["modelName"] = defaultName
		}
		f, err := s.fleetAccess.fleets.Create(ctx, &unstructured.Unstructured{Object: map[string]any{
			"apiVersion": routingAPIVersion, "kind": "ModelFleet", "metadata": map[string]any{"name": name, "namespace": ns.Name}, "spec": spec,
		}}, meta.CreateOptions{FieldValidation: meta.FieldValidationStrict})
		if err != nil {
			t.Fatal(err)
		}
		return string(f.GetUID())
	}
	qwen, eval := createFleet("qwen-prod", "qwen-chat"), createFleet("eval", "")
	createFleet("not-permitted", "private")
	h := s.Handler()
	session := login(t, h, user.Name, password)
	opts := do(h, "GET", selfKeyPath+"/scope-options", session, "")
	requireKeyStatus(t, opts, 200)
	if !strings.Contains(opts.Body.String(), qwen) || !strings.Contains(opts.Body.String(), eval) || strings.Contains(opts.Body.String(), "private") {
		t.Fatal("Fleet choices do not match IAM use permissions")
	}
	type issued struct {
		ID, Value string
		FleetUIDs []string
	}
	issue := func(name, uid string) issued {
		t.Helper()
		rec := postFleetKey(h, session, name, fmt.Sprintf(`{"name":%q,"expiresInDays":7,"fleetUIDs":[%q]}`, name, uid))
		requireKeyStatus(t, rec, 201)
		var k issued
		if json.Unmarshal(rec.Body.Bytes(), &k) != nil || k.ID == "" || k.Value == "" || !slices.Equal(k.FleetUIDs, []string{uid}) {
			t.Fatal("missing Key or Fleet scope")
		}
		return k
	}
	k1, k2 := issue("first", qwen), issue("second", eval)
	readConsumer := func(k issued, expected map[string]string) *unstructured.Unstructured {
		t.Helper()
		c, err := s.fleetAccess.consumers.Get(ctx, s.fleetAccess.consumerName(k.ID), meta.GetOptions{})
		if err != nil {
			t.Fatal(err)
		}
		models, err := consumerBindings(c)
		if err != nil || len(models) != len(expected) {
			t.Fatalf("unexpected consumer bindings: %v (%v)", models, err)
		}
		for _, m := range models {
			if expected[m.Name] != m.Fleet {
				t.Fatalf("unexpected consumer binding %q -> %q", m.Name, m.Fleet)
			}
		}
		ref, _, _ := unstructured.NestedString(c.Object, "spec", "credentialsSecretRef")
		secret, err := kube.Typed().CoreV1().Secrets(ns.Name).Get(ctx, ref, meta.GetOptions{})
		if err != nil || len(secret.Data) != 1 || string(secret.Data["key"]) != k.Value {
			t.Fatal("expected a private single-value Secret matching the issued credential")
		}
		return c
	}
	consumer := readConsumer(k1, map[string]string{"qwen-chat": "qwen-prod"})
	other := readConsumer(k2, map[string]string{"eval": "eval"})
	if consumer.GetUID() == other.GetUID() || k1.Value == k2.Value {
		t.Fatal("two keys share a consumer or a secret value")
	}
	replace := fmt.Sprintf(`{"fleetUIDs":[%q,%q]}`, qwen, eval)
	rec := patchSelfKey(h, session, k1.ID, `"1"`, replace)
	requireKeyStatus(t, rec, 200)
	if c := readConsumer(k1, map[string]string{"qwen-chat": "qwen-prod", "eval": "eval"}); c.GetUID() != consumer.GetUID() || c.GetResourceVersion() == consumer.GetResourceVersion() {
		t.Fatal("editing scope must update the original consumer")
	}
	requireKeyStatus(t, patchSelfKey(h, session, k1.ID, `"1"`, `{"fleetUIDs":[]}`), 412)
	requireKeyStatus(t, patchSelfKey(h, session, k1.ID, rec.Header().Get("ETag"), `{"fleetUIDs":[]}`), 200)
	readConsumer(k1, map[string]string{})
	requireKeyStatus(t, do(h, "POST", "/v1/chat/completions", k1.Value, `{"model":"qwen-chat"}`), 403)
	requireKeyStatus(t, do(h, "DELETE", selfKeyPath+"/"+k1.ID, session, ""), http.StatusNoContent)
	requireKeyStatus(t, do(h, "GET", "/v1/models", k1.Value, ""), http.StatusUnauthorized)
	if _, err := s.fleetAccess.consumers.Get(ctx, consumer.GetName(), meta.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatalf("deleted consumer is still present (%v)", err)
	}
	// Without a gateway, cleanup must keep the Secret until a withdrawal has been confirmed.
	secrets := kube.Typed().CoreV1().Secrets(ns.Name)
	if _, err := secrets.Get(ctx, consumer.GetName(), meta.GetOptions{}); err != nil {
		t.Fatalf("credential removed before confirmation: %v", err)
	}
	s.fleetAccess.gatewayCheck = func(context.Context) ([]gatewayReplicaConfig, error) { return []gatewayReplicaConfig{{}}, nil }
	if err := keys.CleanManagedKeys(ctx, "kind-test", s.fleetAccess, func(context.Context, router.Key) (bool, error) { return true, nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := secrets.Get(ctx, consumer.GetName(), meta.GetOptions{}); !apierrors.IsNotFound(err) {
		t.Fatal("removed key's Secret still exists after confirmed withdrawal")
	}
	if readConsumer(k2, map[string]string{"eval": "eval"}).GetUID() != other.GetUID() {
		t.Fatal("deleting the first key changed the other consumer")
	}
	requireKeyStatus(t, do(h, "GET", "/v1/models", k2.Value, ""), http.StatusOK)
}

func dedicatedPerKeyKube(t *testing.T) *cluster.Kube {
	t.Helper()
	path := os.Getenv("MODELSPHERE_PERKEY_TEST_KUBECONFIG")
	if path == "" {
		t.Fatal("set MODELSPHERE_PERKEY_TEST_KUBECONFIG to a disposable kind kubeconfig")
	}
	conf, err := clientcmd.LoadFromFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(conf.CurrentContext, "kind-ms-perkey-") {
		t.Fatal("dedicated kind-ms-perkey-* context required")
	}
	kindContext := conf.Contexts[conf.CurrentContext]
	if kindContext == nil || kindContext.Cluster != conf.CurrentContext || conf.Clusters[kindContext.Cluster] == nil {
		t.Fatal("expected a dedicated kind cluster and matching context")
	}
	serverURL, err := url.Parse(conf.Clusters[kindContext.Cluster].Server)
	if err != nil || serverURL.Scheme != "https" || !net.ParseIP(serverURL.Hostname()).IsLoopback() {
		t.Fatal("the isolated kind API server must use a loopback HTTPS URL")
	}
	kube, err := cluster.NewKube(path, conf.CurrentContext)
	if err != nil {
		t.Fatal(err)
	}
	return kube
}

func newPerKeyKindServer(t *testing.T, kube *cluster.Kube, site config.FleetAccess, fleetNames []string) (*Server, *corev1.Namespace, *iam.User, string) {
	t.Helper()
	ctx := t.Context()
	ns, err := kube.Typed().CoreV1().Namespaces().Create(ctx, &corev1.Namespace{ObjectMeta: meta.ObjectMeta{GenerateName: "perkey-suite-"}}, meta.CreateOptions{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := kube.Typed().CoreV1().Namespaces().Delete(context.Background(), ns.Name, meta.DeleteOptions{Preconditions: &meta.Preconditions{UID: &ns.UID}}); err != nil {
			t.Error(err)
		}
	})
	if site.Namespace == "" {
		site.Namespace = ns.Name
	}
	cfg := &config.Config{Router: config.Router{Secret: ns.Name + "/key-index", SelfAPIKeysSite: site.Site, FleetAccess: &site}}
	log := slog.New(slog.DiscardHandler)
	s := New(cfg, kube, log, "test")
	store := iam.NewStore(kube.Dynamic())
	signer := iam.NewSigner("perkey-test", string(uuid.NewUUID()), time.Hour)
	s.SetIAM(store, signer, iam.NewAuthenticator(store, signer, log), iam.NewAuthorizer(store))
	password := string(uuid.NewUUID())
	hash, err := iam.HashPassword(password)
	if err != nil {
		t.Fatal(err)
	}
	user, err := store.CreateUser(ctx, &iam.User{ObjectMeta: meta.ObjectMeta{Name: ns.Name}, Spec: iam.UserSpec{EncryptedPassword: hash}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = kube.Dynamic().Resource(iam.LoginRecordsGVR).DeleteCollection(context.Background(), meta.DeleteOptions{}, meta.ListOptions{LabelSelector: labels.Set{iam.UsernameLabel: user.Name}.String()})
		_ = store.DeleteUser(context.Background(), user.Name)
	})
	role, err := store.CreateRole(ctx, &iam.IAMRole{ObjectMeta: meta.ObjectMeta{Name: ns.Name}, Spec: iam.IAMRoleSpec{Rules: []rbacv1.PolicyRule{
		{APIGroups: []string{iam.Group}, Resources: []string{"selfapikeys"}, Verbs: []string{"create", "list", "patch", "delete"}},
		{APIGroups: []string{fleetsGVR.Group}, Resources: []string{fleetsGVR.Resource}, Verbs: []string{"use"}, ResourceNames: fleetNames},
	}}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.DeleteRole(context.Background(), role.Name) })
	binding, err := store.CreateRoleBinding(ctx, &iam.IAMRoleBinding{ObjectMeta: meta.ObjectMeta{Name: ns.Name}, Spec: iam.IAMRoleBindingSpec{
		RoleRef:  rbacv1.RoleRef{APIGroup: "rbac.authorization.k8s.io", Kind: "IAMRole", Name: role.Name},
		Subjects: []rbacv1.Subject{{Kind: rbacv1.UserKind, Name: user.Name}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.DeleteRoleBinding(context.Background(), binding.Name) })
	keys := router.NewStore(kube, ns.Name, "key-index", log)
	if err := keys.RetireLegacyKeys(ctx, site.Site); err != nil {
		t.Fatal(err)
	}
	s.EnableRouter(keys)

	return s, ns, user, password
}
