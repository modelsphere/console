package server

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	kubefake "k8s.io/client-go/kubernetes/fake"
	ktest "k8s.io/client-go/testing"
)

func fleetReadContext(ctx context.Context, method string) context.Context {
	request := httptest.NewRequest(method, "/", nil).WithContext(iam.WithRequestAuthorizationCache(ctx))
	return withFleetAccessReads(request).Context()
}

func countScopeReads(actions []ktest.Action, verb, resource, name string) int {
	count := 0
	for _, action := range actions {
		if action.GetVerb() != verb || action.GetResource().Resource != resource {
			continue
		}
		if name != "" {
			get, ok := action.(ktest.GetAction)
			if !ok || get.GetName() != name {
				continue
			}
		}
		count++
	}
	return count
}

func readyScopeReadKeys(t *testing.T, s *Server) []router.Key {
	t.Helper()
	a, ctx := s.fleetAccess, t.Context()
	allowFleetUse(t, s, "bob", "fast")
	pods, err := a.currentGatewayPodSet(ctx)
	if err != nil {
		t.Fatal(err)
	}
	keys := []router.Key{}
	for _, name := range []string{"first", "second"} {
		key, value := resourceTestKey(t, s, name)
		scope, err := a.ProvisionKey(ctx, key, value, []string{"fleet-uid"})
		if err != nil {
			t.Fatal(err)
		}
		key.ConsumerUID = scope.ConsumerUID
		consumer, err := a.getKeyConsumer(ctx, key)
		if err != nil {
			t.Fatal(err)
		}
		generation := consumer.GetGeneration()
		consumer.Object["status"] = map[string]any{
			"observedGeneration": generation, "consumerName": consumer.GetName(), "appliedGatewayNamespace": a.site.GatewayNamespace,
			"conditions": []any{condition("Programmed", generation)}, "models": []any{map[string]any{"name": "fast-model", "fleet": "fast", "accepted": true}},
		}
		if _, err := a.consumers.UpdateStatus(ctx, consumer, metav1.UpdateOptions{}); err != nil {
			t.Fatal(err)
		}
		secret, err := a.getKeyCredential(ctx, key)
		if err != nil {
			t.Fatal(err)
		}
		proof := bindingConfirmation{
			PodSet: pods, ConsumerUID: key.ConsumerUID, ConsumerGeneration: generation, FleetUID: "fleet-uid", FleetGeneration: 1,
			CredentialUID: string(secret.UID), CredentialRevision: secret.ResourceVersion, ExpectedReplicas: 3, ConfirmedReplicas: 3,
			VerifiedAt: a.now().Add(-time.Second), ExpiresAt: a.now().Add(time.Minute),
		}
		if err := a.saveGatewayConfirmation(ctx, consumer, "fast-model", proof); err != nil {
			t.Fatal(err)
		}
		keys = append(keys, key)
	}
	return keys
}

func TestFleetScopeReadsShareAcrossKeysAndRefreshNextRequest(t *testing.T) {
	s := fleetTestServer(t, nil)
	keys := readyScopeReadKeys(t, s)
	a := s.fleetAccess
	dyn := s.kube.Dynamic().(*dynamicfake.FakeDynamicClient)
	typed := s.kube.Typed().(*kubefake.Clientset)
	dyn.ClearActions()
	typed.ClearActions()
	check := func(ctx context.Context, want string) {
		t.Helper()
		for _, key := range keys {
			scope, err := a.KeyScope(ctx, key)
			if err != nil || len(scope.Fleets) != 1 || scope.Fleets[0].State != want {
				t.Fatalf("scope = %+v, error = %v; want %s", scope, err, want)
			}
		}
	}
	first := fleetReadContext(t.Context(), http.MethodGet)
	check(first, "effective")
	if _, err := a.getFleet(first, "fast", "replacement-uid"); !errors.Is(err, errWrongFleet) {
		t.Fatalf("cached Fleet bypassed UID check: %v", err)
	}
	assertCounts := func(times int) {
		t.Helper()
		for _, test := range []struct {
			actions              []ktest.Action
			verb, resource, name string
			perRequest           int
		}{
			{dyn.Actions(), "get", "users", "bob", 1},
			{dyn.Actions(), "get", "modelfleets", "fast", 1},
			{typed.Actions(), "get", "namespaces", "kube-system", 1},
			{typed.Actions(), "get", "configmaps", a.guardName("test-cluster", "fleet-uid"), 1},
			{typed.Actions(), "get", "services", "higress-gateway", 0},
			{typed.Actions(), "list", "endpointslices", "", 0},
			{typed.Actions(), "get", "pods", "", 0},
			{typed.Actions(), "get", "secrets", "", 0},
		} {
			if got := countScopeReads(test.actions, test.verb, test.resource, test.name); got != test.perRequest*times {
				t.Errorf("%s %s %s = %d; want %d", test.verb, test.resource, test.name, got, test.perRequest*times)
			}
		}
	}
	assertCounts(1)
	podsGVR := schema.GroupVersionResource{Version: "v1", Resource: "pods"}
	obj, err := typed.Tracker().Get(podsGVR, "higress-system", "gateway-1")
	if err != nil {
		t.Fatal(err)
	}
	pod := obj.(*corev1.Pod).DeepCopy()
	pod.Status.ContainerStatuses[0].ContainerID = "containerd://replacement"
	if err := typed.Tracker().Update(podsGVR, pod, pod.Namespace); err != nil {
		t.Fatal(err)
	}
	check(fleetReadContext(t.Context(), http.MethodGet), "effective")
	assertCounts(2)
	configMapsGVR := schema.GroupVersionResource{Version: "v1", Resource: "configmaps"}
	obj, err = typed.Tracker().Get(configMapsGVR, a.namespace, a.guardName("test-cluster", "fleet-uid"))
	if err != nil {
		t.Fatal(err)
	}
	guard := obj.(*corev1.ConfigMap).DeepCopy()
	closed, _ := json.Marshal(fleetGrantGuard{DeleteTask: "deleting"})
	guard.Data["coordination.json"] = string(closed)
	if err := typed.Tracker().Update(configMapsGVR, guard, guard.Namespace); err != nil {
		t.Fatal(err)
	}
	check(fleetReadContext(t.Context(), http.MethodHead), "rejected")
	userObj, err := dyn.Tracker().Get(iam.UsersGVR, "", "bob")
	if err != nil {
		t.Fatal(err)
	}
	user := userObj.(*unstructured.Unstructured).DeepCopy()
	if err := unstructured.SetNestedField(user.Object, string(iam.UserDisabled), "status", "state"); err != nil {
		t.Fatal(err)
	}
	if err := dyn.Tracker().Update(iam.UsersGVR, user, ""); err != nil {
		t.Fatal(err)
	}
	if _, err := a.KeyScope(fleetReadContext(t.Context(), http.MethodGet), keys[0]); !errors.Is(err, router.ErrModelForbidden) {
		t.Fatalf("next request retained disabled user access: %v", err)
	}
}

func TestFleetScopeReadsOnlyCacheReadRequests(t *testing.T) {
	s := fleetTestServer(t, nil)
	typed := s.kube.Typed().(*kubefake.Clientset)
	for _, method := range []string{http.MethodGet, http.MethodHead, http.MethodPost, http.MethodPatch, http.MethodDelete, "background"} {
		t.Run(method, func(t *testing.T) {
			typed.ClearActions()
			ctx := t.Context()
			if method != "background" {
				ctx = fleetReadContext(ctx, method)
			}
			for range 2 {
				if _, err := s.fleetAccess.clusterUID(ctx); err != nil {
					t.Fatal(err)
				}
			}
			want := 2
			if method == http.MethodGet || method == http.MethodHead {
				want = 1
			}
			if got := countScopeReads(typed.Actions(), "get", "namespaces", "kube-system"); got != want {
				t.Fatalf("namespace reads = %d; want %d", got, want)
			}
		})
	}
}

func TestFleetScopeReadsReuseAuthenticatedUser(t *testing.T) {
	s := fleetTestServer(t, nil)
	user, err := s.store.GetUser(t.Context(), "bob")
	if err != nil {
		t.Fatal(err)
	}
	dyn := s.kube.Dynamic().(*dynamicfake.FakeDynamicClient)
	dyn.ClearActions()
	ctx := fleetReadContext(context.WithValue(t.Context(), activeUserKey, user), http.MethodGet)
	owner := router.KeyOwner{UID: string(user.UID), SiteID: "site-a"}
	if _, err := s.fleetAccess.scopeIdentity(ctx, owner, "bob"); err != nil {
		t.Fatal(err)
	}
	if got := countScopeReads(dyn.Actions(), "get", "users", "bob"); got != 0 {
		t.Fatalf("authenticated user reread %d times", got)
	}
	owner.UID = "replacement-uid"
	if _, err := s.fleetAccess.scopeIdentity(ctx, owner, "bob"); !errors.Is(err, router.ErrModelForbidden) {
		t.Fatalf("cached user bypassed UID check: %v", err)
	}
}
