package server

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"errors"
	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
	core "k8s.io/api/core/v1"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/types"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	kubefake "k8s.io/client-go/kubernetes/fake"
	ktest "k8s.io/client-go/testing"
)

const testFleet = routerAPIPrefix + "/sites/site-a/namespaces/models/fleets/fast"

func condition(name string, generation int64) map[string]any {
	return map[string]any{"type": name, "status": "True", "observedGeneration": generation}
}

func fleetTestServer(t *testing.T, loseReply *bool) *Server {
	t.Helper()
	return fleetTestServerWithGateway(t, loseReply, "")
}

func fleetTestServerWithGateway(t *testing.T, loseReply *bool, gateway string) *Server {
	t.Helper()
	return fleetTestServerWithBackends(t, loseReply, gateway, "http://gateway.invalid", true)
}

func fleetTestServerWithBackends(t *testing.T, loseReply *bool, gateway, legacyGateway string, retired bool) *Server {
	t.Helper()
	cfg := &config.Config{
		Backends: []config.Backend{{Name: "llm", Prefix: "/api/llm", URL: legacyGateway}},
		Router: config.Router{
			Secret: "console/console-api-keys", Backend: "llm", SelfAPIKeysSite: "site-a",
			FleetAccess: &config.FleetAccess{Site: "site-a", Namespace: "models", GatewayNamespace: "higress-system", GatewayURL: gateway, PublicBaseURL: "https://console.example/v1"},
		},
	}
	fleet := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": routingAPIVersion, "kind": "ModelFleet", "spec": map[string]any{"modelName": "fast-model"},
		"status": map[string]any{"observedGeneration": int64(1), "conditions": []any{condition("Ready", 1), condition("GatewaySynced", 1)}},
	}}
	fleet.SetName("fast")
	fleet.SetNamespace("models")
	fleet.SetUID("fleet-uid")
	fleet.SetGeneration(1)
	s := testServerWithConfig(t, cfg, fleet, testConsumerCRD())
	dyn := s.kube.Dynamic().(*dynamicfake.FakeDynamicClient)
	dyn.PrependReactor("create", "apiconsumers", func(action ktest.Action) (bool, runtime.Object, error) {
		obj := action.(ktest.CreateAction).GetObject().(*unstructured.Unstructured)
		obj.SetUID(types.UID("uid-" + obj.GetName()))
		obj.SetResourceVersion("1")
		obj.SetGeneration(1)
		return false, nil, nil
	})
	dyn.PrependReactor("patch", "apiconsumers", func(action ktest.Action) (bool, runtime.Object, error) {
		before, err := dyn.Tracker().Get(consumersGVR, "models", action.(ktest.PatchAction).GetName())
		if err != nil {
			return true, nil, err
		}
		handled, result, err := ktest.ObjectReaction(dyn.Tracker())(action)
		if err != nil || !handled {
			return handled, result, err
		}
		old, obj := before.(*unstructured.Unstructured), result.(*unstructured.Unstructured)
		version, _ := strconv.Atoi(old.GetResourceVersion())
		obj.SetResourceVersion(strconv.Itoa(version + 1))
		oldSpec, _, _ := unstructured.NestedMap(old.Object, "spec")
		newSpec, _, _ := unstructured.NestedMap(obj.Object, "spec")
		oldJSON, _ := json.Marshal(oldSpec)
		newJSON, _ := json.Marshal(newSpec)
		if string(oldJSON) != string(newJSON) {
			obj.SetGeneration(old.GetGeneration() + 1)
		}
		err = dyn.Tracker().Update(consumersGVR, obj, "models")
		if err == nil && loseReply != nil && *loseReply {
			*loseReply = false
			err = apierrors.NewTimeoutError("simulated lost reply", 0)
		}
		return true, obj, err
	})
	objects := []runtime.Object{
		&core.Namespace{ObjectMeta: meta.ObjectMeta{Name: "kube-system", UID: "test-cluster"}},
		&core.Namespace{ObjectMeta: meta.ObjectMeta{Name: "models"}},
	}
	kube := kubefake.NewSimpleClientset(objects...)

	kube.PrependReactor("create", "secrets", func(action ktest.Action) (bool, runtime.Object, error) {
		obj := action.(ktest.CreateAction).GetObject().(*core.Secret)
		obj.UID, obj.ResourceVersion = types.UID("uid-"+obj.Name), "1"
		return false, nil, nil
	})
	s.kube.WithTyped(kube)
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
	if retired {
		if err := keys.RetireLegacyKeys(t.Context(), "site-a"); err != nil {
			t.Fatal(err)
		}
	}
	s.EnableRouter(keys)
	allowSelfKeys(t, s, "bob", "list", "create", "patch", "delete")
	return s
}

func TestFleetdCleanupTokenCanOnlyCloseTheConfiguredFleet(t *testing.T) {
	s := fleetTestServer(t, nil)
	token := strings.Repeat("fleet-cleanup-test-", 3)
	t.Setenv("FLEET_CLEANUP_TEST", token)
	s.fleetAccess.site.CleanupTokenEnv = "FLEET_CLEANUP_TEST"
	a, h := s.fleetAccess, s.Handler()

	key, value := resourceTestKey(t, s, "first")
	allowFleetUse(t, s, "bob", "fast")
	if _, err := a.ProvisionKey(t.Context(), key, value, []string{"fleet-uid"}); err != nil {
		t.Fatal(err)
	}
	requireKeyStatus(t, do(h, "GET", testFleet+"/access", token, ""), 401)
	requireKeyStatus(t, do(h, "POST", testFleet+"/grant-changes", token, "{}"), 401)
	requireKeyStatus(t, do(h, "GET", selfKeyPath, token, ""), 401)
	closePath := testFleet + "/access/close"
	const close = `{"fleetUID":"fleet-uid","deleteTaskID":"worker-task","clusterUID":"test-cluster"}`
	requireKeyStatus(t, do(h, "POST", closePath, "wrong", close), 401)
	requireKeyStatus(t, do(h, "POST", closePath, token, `{"fleetUID":"fleet-uid","deleteTaskID":"worker-task"}`), 422)
	requireKeyStatus(t, do(h, "POST", closePath, token, strings.Replace(close, "test-cluster", "other-cluster", 1)), 404)
	requireKeyStatus(t, do(h, "POST", strings.Replace(closePath, "/models/", "/other/", 1), token, close), 404)
	requireKeyStatus(t, do(h, "POST", closePath, token, close), 204)
	requireKeyStatus(t, do(h, "POST", closePath, token, close), 204)
	consumer, err := a.getKeyConsumer(t.Context(), key)
	if err != nil {
		t.Fatal(err)
	}
	if models, err := consumerBindings(consumer); err != nil || len(models) != 0 {
		t.Fatalf("delegated cleanup left the user's authorization: %v, %v", models, err)
	}
}

func allowFleetUse(t *testing.T, s *Server, user string, fleetNames ...string) {
	t.Helper()
	role, err := s.store.CreateRole(t.Context(), &iam.IAMRole{ObjectMeta: meta.ObjectMeta{Name: "use-fleets-" + user},
		Spec: iam.IAMRoleSpec{Rules: []rbacv1.PolicyRule{{APIGroups: []string{fleetsGVR.Group}, Resources: []string{fleetsGVR.Resource}, Verbs: []string{"use"}, ResourceNames: fleetNames}}}})
	if err != nil {
		t.Fatal(err)
	}
	_, err = s.store.CreateRoleBinding(t.Context(), &iam.IAMRoleBinding{ObjectMeta: meta.ObjectMeta{Name: "use-fleets-" + user},
		Spec: iam.IAMRoleBindingSpec{RoleRef: rbacv1.RoleRef{Name: role.Name}, Subjects: []rbacv1.Subject{{Kind: rbacv1.UserKind, Name: user}}}})
	if err != nil {
		t.Fatal(err)
	}
}

func resourceTestKey(t *testing.T, s *Server, name string) (router.Key, string) {
	t.Helper()
	keys := router.NewStore(s.kube, "console", "fixture-seeds", s.log)
	key, value, err := keys.Create(t.Context(), router.Input{Name: name, CreatedBy: "bob"})
	if err != nil {
		t.Fatal(err)
	}
	key.OwnerUID = "bob-uid"
	key.SiteID = "site-a"
	return key, value
}

func TestKeyFleetResourcesIsolation(t *testing.T) {
	s := fleetTestServer(t, nil)
	a := s.fleetAccess
	owner := router.KeyOwner{UID: "bob-uid", SiteID: "site-a"}
	ctx := withIdentity(t.Context(), &iam.Identity{Name: "bob", UID: owner.UID})
	if opts, err := a.ScopeOptions(ctx, owner); err != nil || len(opts) != 0 {
		t.Fatalf("unauthorized options: %v %v", opts, err)
	}
	fast, err := a.getFleet(ctx, "fast", "fleet-uid")
	if err != nil {
		t.Fatal(err)
	}
	deep := fast.DeepCopy()
	deep.SetUID("deep-uid")
	deep.SetName("deep")
	delete(deep.Object["spec"].(map[string]any), "modelName")
	if _, err = a.fleets.Create(ctx, deep, meta.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	allowFleetUse(t, s, "bob", "fast", "deep")
	opts, err := a.ScopeOptions(ctx, owner)
	if err != nil || len(opts) != 2 || opts[0].DefaultName != "deep" || opts[1].DefaultName != "fast-model" {
		t.Fatalf("before first key: %+v %v", opts, err)
	}
	k1, v1 := resourceTestKey(t, s, "k1")
	k2, v2 := resourceTestKey(t, s, "k2")
	one, err := a.ProvisionKey(ctx, k1, v1, []string{"fleet-uid"})
	if err != nil {
		t.Fatal(err)
	}
	two, err := a.ProvisionKey(ctx, k2, v2, []string{"deep-uid"})
	if err != nil {
		t.Fatal(err)
	}
	if one.ConsumerUID == two.ConsumerUID || len(one.Fleets) != 1 || one.Revision != 1 || two.Revision != 1 {
		t.Fatalf("unexpected initial scopes: %+v %+v", one, two)
	}
	k1.ConsumerUID = one.ConsumerUID
	k2.ConsumerUID = two.ConsumerUID
	for _, k := range []router.Key{k1, k2} {
		sec, err := a.getKeyCredential(ctx, k)
		if err != nil || len(sec.Data) != 1 || !k.MatchesValue(string(sec.Data["key"])) {
			t.Fatalf("dedicated credential verification: %v", err)
		}
	}
	if retry, err := a.ProvisionKey(ctx, k1, v1, []string{"fleet-uid"}); err != nil || retry.ConsumerUID != one.ConsumerUID || retry.Revision != 1 {
		t.Fatalf("provision retry: %+v %v", retry, err)
	}
	if _, err := a.ProvisionKey(ctx, k1, v2, []string{"fleet-uid"}); !errors.Is(err, errOwnerClash) {
		t.Fatalf("wrong secret accepted: %v", err)
	}
	if _, _, err = a.resolveKeyBindings(ctx, k1, "deep"); !errors.Is(err, router.ErrModelForbidden) {
		t.Fatalf("unselected binding: %v", err)
	}
	if _, _, err = a.resolveKeyBindings(ctx, k1, "fast-model"); !errors.Is(err, router.ErrModelPending) {
		t.Fatalf("unconfirmed binding: %v", err)
	}
	if _, err := a.ReplaceKeyScope(ctx, k1, 1, []string{"deep-uid", "not-authorized"}); !errors.Is(err, router.ErrModelForbidden) {
		t.Fatalf("invalid combination: %v", err)
	}
	if scope, err := a.KeyScope(ctx, k1); err != nil || scope.Revision != 1 || len(scope.Fleets) != 1 {
		t.Fatalf("partially saved: %+v %v", scope, err)
	}
	scope, err := a.ReplaceKeyScope(ctx, k1, 1, []string{"deep-uid", "fleet-uid"})
	if err != nil || scope.ConsumerUID != one.ConsumerUID || scope.Revision != 2 || len(scope.Fleets) != 2 {
		t.Fatalf("edit: %+v %v", scope, err)
	}
	if _, err := a.ReplaceKeyScope(ctx, k1, 1, []string{}); !errors.Is(err, router.ErrStaleKey) {
		t.Fatalf("stale edit: %v", err)
	}
	if scope, err = a.ReplaceKeyScope(ctx, k1, 2, []string{}); err != nil || scope.Revision != 3 || len(scope.Fleets) != 0 {
		t.Fatalf("empty scope: %+v %v", scope, err)
	}
	if models, _, err := a.resolveKeyBindings(ctx, k1, ""); err != nil || len(models) != 0 {
		t.Fatalf("empty discovery: %+v %v", models, err)
	}
	if scope, err = a.KeyScope(ctx, k2); err != nil || scope.Revision != 1 || len(scope.Fleets) != 1 {
		t.Fatalf("second key changed: %+v %v", scope, err)
	}
	wrong := k1
	wrong.OwnerUID = k2.ID
	if err := a.RemoveKey(ctx, wrong); !errors.Is(err, errOwnerClash) {
		t.Fatalf("ownership bypass: %v", err)
	}
}
func TestKeyScopeTracksFleetIdentity(t *testing.T) {
	s := fleetTestServer(t, nil)
	ctx := t.Context()
	a := s.fleetAccess
	allowFleetUse(t, s, "bob", "fast")
	key, value := resourceTestKey(t, s, "rename")
	scope, err := a.ProvisionKey(ctx, key, value, []string{"fleet-uid"})
	if err != nil {
		t.Fatal(err)
	}
	key.ConsumerUID = scope.ConsumerUID
	f, err := a.getFleet(ctx, "fast", "fleet-uid")
	if err != nil {
		t.Fatal(err)
	}
	if err = unstructured.SetNestedField(f.Object, "renamed", "spec", "modelName"); err != nil {
		t.Fatal(err)
	}
	if _, err = a.fleets.Update(ctx, f, meta.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, _, err = a.resolveKeyBindings(ctx, key, "fast-model"); !errors.Is(err, router.ErrModelForbidden) {
		t.Fatalf("old default is callable: %v", err)
	}
	if err = a.reconcileKeyScope(ctx, key); err != nil {
		t.Fatal(err)
	}
	scope, err = a.KeyScope(ctx, key)
	if err != nil || len(scope.Fleets) != 1 || scope.Fleets[0].DefaultName != "renamed" || scope.Revision != 2 {
		t.Fatalf("rename: %+v %v", scope, err)
	}
	if err = a.fleets.Delete(ctx, "fast", meta.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	f.SetUID("replacement")
	if _, err = a.fleets.Create(ctx, f, meta.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, _, err = a.resolveKeyBindings(ctx, key, "renamed"); !errors.Is(err, router.ErrModelForbidden) {
		t.Fatalf("recreated fleet inherited access: %v", err)
	}
	if err = a.reconcileKeyScope(ctx, key); err != nil {
		t.Fatal(err)
	}
	if scope, err = a.KeyScope(ctx, key); err != nil || len(scope.Fleets) != 0 || scope.Revision != 3 {
		t.Fatalf("deleted fleet wasn't removed: %+v %v", scope, err)
	}
}

func TestRemoveKeyWaitsForConsumerDeletionAndPreservesSibling(t *testing.T) {
	s := fleetTestServer(t, nil)
	a := s.fleetAccess
	ctx := t.Context()
	allowFleetUse(t, s, "bob", "fast")
	one, v1 := resourceTestKey(t, s, "one")
	two, v2 := resourceTestKey(t, s, "two")
	sc, err := a.ProvisionKey(ctx, one, v1, []string{"fleet-uid"})
	if err != nil {
		t.Fatal(err)
	}
	one.ConsumerUID = sc.ConsumerUID
	sc, err = a.ProvisionKey(ctx, two, v2, []string{"fleet-uid"})
	if err != nil {
		t.Fatal(err)
	}
	two.ConsumerUID = sc.ConsumerUID
	pending := true
	dyn := s.kube.Dynamic().(*dynamicfake.FakeDynamicClient)
	dyn.PrependReactor("delete", "apiconsumers", func(action ktest.Action) (bool, runtime.Object, error) {
		if pending && action.(ktest.DeleteAction).GetName() == a.consumerName(one.ID) {
			return true, nil, nil
		}
		return false, nil, nil
	})
	if err := a.RemoveKey(ctx, one); !errors.Is(err, router.ErrModelPending) {
		t.Fatalf("credential cleanup before consumer deletion: %v", err)
	}
	if _, err := a.getKeyCredential(ctx, one); err != nil {
		t.Fatalf("credential removed before consumer deletion: %v", err)
	}
	pending = false
	if err = a.RemoveKey(ctx, one); err != nil {
		t.Fatal(err)
	}
	if _, err = a.getKeyCredential(ctx, one); !apierrors.IsNotFound(err) {
		t.Fatalf("secret remains: %v", err)
	}
	if err = a.RemoveKey(ctx, one); err != nil {
		t.Fatalf("repeat cleanup: %v", err)
	}
	if _, err = a.getKeyCredential(ctx, two); err != nil {
		t.Fatal(err)
	}
	if sc, err = a.KeyScope(ctx, two); err != nil || len(sc.Fleets) != 1 || sc.Revision != 1 {
		t.Fatalf("second key changed: %+v %v", sc, err)
	}
}

func TestCloseFleetFencesRegisteredScopeWrite(t *testing.T) {
	s := fleetTestServer(t, nil)
	a := s.fleetAccess
	ctx := t.Context()
	allowFleetUse(t, s, "bob", "fast")
	key, value := resourceTestKey(t, s, "open")
	scope, err := a.ProvisionKey(ctx, key, value, []string{})
	if err != nil {
		t.Fatal(err)
	}
	key.ConsumerUID = scope.ConsumerUID
	obj, err := a.getKeyConsumer(ctx, key)
	if err != nil {
		t.Fatal(err)
	}
	attempt := grantAttempt{ConsumerName: obj.GetName(), ConsumerUID: key.ConsumerUID, Version: obj.GetResourceVersion()}
	if err := a.registerScopeWrite(ctx, "test-cluster", "fleet-uid", "paused-write", attempt); err != nil {
		t.Fatal(err)
	}
	if err := a.closeFleetAccess(ctx, "fast", "fleet-uid", "delete-task", "test-cluster"); err != nil {
		t.Fatal(err)
	}
	if _, err := a.patchConsumer(ctx, obj, []fleetBinding{{Name: "fast-model", Fleet: "fast"}}, map[string]string{"fast-model": "fleet-uid"}, 2, "paused-write"); err == nil {
		t.Fatal("late PATCH was accepted")
	}
	if err := a.registerScopeWrite(ctx, "test-cluster", "fleet-uid", "late", attempt); !errors.Is(err, errFleetClosed) {
		t.Fatalf("closed guard accepted registration: %v", err)
	}
	sc, err := a.KeyScope(ctx, key)
	if err != nil || len(sc.Fleets) != 0 {
		t.Fatalf("scope leaked across deletion: %+v %v", sc, err)
	}
}

func TestRecoverCommittedScopePatch(t *testing.T) {
	lost := true
	s := fleetTestServer(t, &lost)
	a := s.fleetAccess
	ctx := t.Context()
	allowFleetUse(t, s, "bob", "fast")
	key, value := resourceTestKey(t, s, "recover")
	scope, err := a.ProvisionKey(ctx, key, value, []string{"fleet-uid"})
	if err != nil || scope.Revision != 1 || len(scope.Fleets) != 1 {
		t.Fatalf("failed to recover commit: %+v %v", scope, err)
	}
	key.ConsumerUID = scope.ConsumerUID
	lost = true
	scope, err = a.ReplaceKeyScope(ctx, key, 1, []string{})
	if err != nil || scope.Revision != 2 || len(scope.Fleets) != 0 {
		t.Fatalf("failed to recover edit: %+v %v", scope, err)
	}
	guard, err := a.readGuard(ctx, "test-cluster", "fleet-uid")
	if err != nil || len(guard.InFlight) != 0 {
		t.Fatalf("committed write retained a registration: %+v %v", guard, err)
	}
}

func TestTemporaryIAMReadFailurePreservesIssuedScope(t *testing.T) {
	s := fleetTestServer(t, nil)
	a := s.fleetAccess
	ctx := t.Context()
	allowFleetUse(t, s, "bob", "fast")
	key, value := resourceTestKey(t, s, "read-error")
	scope, err := a.ProvisionKey(ctx, key, value, []string{"fleet-uid"})
	if err != nil {
		t.Fatal(err)
	}
	key.ConsumerUID = scope.ConsumerUID
	failed := true
	dyn := s.kube.Dynamic().(*dynamicfake.FakeDynamicClient)
	dyn.PrependReactor("get", iam.RolesGVR.Resource, func(action ktest.Action) (bool, runtime.Object, error) {
		if failed && action.(ktest.GetAction).GetName() == "use-fleets-bob" {
			return true, nil, apierrors.NewServiceUnavailable("temporary role lookup failure")
		}
		return false, nil, nil
	})
	if err = a.reconcileKeyScope(ctx, key); !apierrors.IsServiceUnavailable(err) {
		t.Fatalf("expected transient error: %v", err)
	}
	if _, _, err = a.resolveKeyBindings(ctx, key, "fast-model"); !apierrors.IsServiceUnavailable(err) {
		t.Fatalf("lookup error reported as authorization decision: %v", err)
	}
	failed = false
	if scope, err = a.KeyScope(ctx, key); err != nil || scope.Revision != 1 || len(scope.Fleets) != 1 {
		t.Fatalf("temporary failure erased the scope: %+v %v", scope, err)
	}
	if err = s.kube.Dynamic().Resource(iam.RolesGVR).Delete(ctx, "use-fleets-bob", meta.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	if err = a.reconcileKeyScope(ctx, key); err != nil {
		t.Fatal(err)
	}
	if scope, err = a.KeyScope(ctx, key); err != nil || scope.Revision != 2 || len(scope.Fleets) != 0 {
		t.Fatalf("genuine role removal failed to revoke scope: %+v %v", scope, err)
	}
}

func TestBindingPrunedByOldCRDRefusesIssuance(t *testing.T) {
	for _, ids := range [][]string{{}, {"fleet-uid"}} {
		t.Run(strconv.Itoa(len(ids)), func(t *testing.T) {
			s := fleetTestServer(t, nil)
			a := s.fleetAccess
			ctx := t.Context()
			allowFleetUse(t, s, "bob", "fast")
			dyn := s.kube.Dynamic().(*dynamicfake.FakeDynamicClient)
			dyn.PrependReactor("patch", "apiconsumers", func(action ktest.Action) (bool, runtime.Object, error) {
				handled, obj, err := ktest.ObjectReaction(dyn.Tracker())(action)
				if !handled || err != nil {
					return handled, obj, err
				}
				consumer := obj.(*unstructured.Unstructured)
				unstructured.RemoveNestedField(consumer.Object, "spec", "models")
				if err := dyn.Tracker().Update(consumersGVR, consumer, "models"); err != nil {
					return true, nil, err
				}
				return true, consumer, nil
			})
			key, value := resourceTestKey(t, s, "pruned")
			if _, err := a.ProvisionKey(ctx, key, value, ids); err == nil {
				t.Fatal("pruned scope reported as issued")
			}
		})
	}
}

func TestTemporaryDefaultNameConflictPreservesSelection(t *testing.T) {
	s := fleetTestServer(t, nil)
	a := s.fleetAccess
	ctx := t.Context()
	allowFleetUse(t, s, "bob", "fast")
	key, value := resourceTestKey(t, s, "default-conflict")
	scope, err := a.ProvisionKey(ctx, key, value, []string{"fleet-uid"})
	if err != nil {
		t.Fatal(err)
	}
	key.ConsumerUID = scope.ConsumerUID
	f, err := a.getFleet(ctx, "fast", "fleet-uid")
	if err != nil {
		t.Fatal(err)
	}
	copy := f.DeepCopy()
	copy.SetUID("another-fleet")
	copy.SetName("another")
	if _, err = a.fleets.Create(ctx, copy, meta.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := a.ReplaceKeyScope(ctx, key, 1, []string{"fleet-uid"}); err == nil {
		t.Fatal("conflicting default allowed on write")
	}
	if err = a.reconcileKeyScope(ctx, key); err != nil {
		t.Fatal(err)
	}
	if sc, err := a.KeyScope(ctx, key); err != nil || sc.Revision != 1 || len(sc.Fleets) != 1 || sc.Fleets[0].FleetUID != "fleet-uid" {
		t.Fatalf("temporary conflict erased selection: %+v %v", sc, err)
	}
}

func TestKeyBindingUsesControllerReadinessWithoutGatewayInspection(t *testing.T) {
	for _, tt := range []struct {
		name       string
		published  bool
		stale      bool
		rejected   bool
		fleetReady bool
		want       error
	}{
		{name: "awaiting publication", want: router.ErrModelPending},
		{name: "stale publication", published: true, stale: true, want: router.ErrModelPending},
		{name: "rejected binding", published: true, rejected: true, want: router.ErrModelForbidden},
		{name: "no ready members", published: true, want: router.ErrModelPending},
		{name: "controller ready", published: true, fleetReady: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := fleetTestServer(t, nil)
			a, ctx := s.fleetAccess, t.Context()
			allowFleetUse(t, s, "bob", "fast")
			key, value := resourceTestKey(t, s, "authorization")
			scope, err := a.ProvisionKey(ctx, key, value, []string{"fleet-uid"})
			if err != nil {
				t.Fatal(err)
			}
			key.ConsumerUID = scope.ConsumerUID
			consumer, err := a.getKeyConsumer(ctx, key)
			if err != nil {
				t.Fatal(err)
			}
			if tt.published {
				gen := consumer.GetGeneration()
				consumer.Object["status"] = map[string]any{
					"observedGeneration": gen, "consumerName": consumer.GetName(), "appliedGatewayNamespace": a.site.GatewayNamespace,
					"conditions": []any{condition("Programmed", gen)},
					"models":     []any{map[string]any{"name": "fast-model", "fleet": "fast", "accepted": !tt.rejected}},
				}
				if tt.stale {
					consumer.SetGeneration(gen + 1)
				}
				if _, err := a.consumers.UpdateStatus(ctx, consumer, meta.UpdateOptions{}); err != nil {
					t.Fatal(err)
				}
			}
			if !tt.fleetReady {
				fleet, err := a.getFleet(ctx, "fast", "fleet-uid")
				if err != nil {
					t.Fatal(err)
				}
				fleet.Object["status"] = map[string]any{
					"observedGeneration": fleet.GetGeneration(),
					"conditions":         []any{map[string]any{"type": "Ready", "status": "False", "reason": "NoReadyMember", "observedGeneration": fleet.GetGeneration()}},
				}
				if _, err := a.fleets.UpdateStatus(ctx, fleet, meta.UpdateOptions{}); err != nil {
					t.Fatal(err)
				}
			}
			typed := s.kube.Typed().(*kubefake.Clientset)
			typed.ClearActions()
			scope, err = a.KeyScope(ctx, key)
			if err != nil || len(scope.Fleets) != 1 || scope.Fleets[0].DefaultName != "fast-model" {
				t.Fatalf("selected scope = %+v, error = %v", scope, err)
			}
			data, err := json.Marshal(scope.Fleets)
			if err != nil || strings.Contains(string(data), `"state"`) {
				t.Fatalf("scope exposed a synchronization state: %s, %v", data, err)
			}
			models, credential, err := a.resolveKeyBindings(ctx, key, "fast-model")
			if !errors.Is(err, tt.want) {
				t.Fatalf("inference error = %v; want %v", err, tt.want)
			}
			if tt.want == nil && (len(models) != 1 || credential == nil) {
				t.Fatalf("controller-ready binding was not resolved: %v, %v", models, credential)
			}
			for _, action := range typed.Actions() {
				switch action.GetResource().Resource {
				case "services", "endpointslices", "pods":
					t.Fatalf("Console inspected gateway resources: %v", action)
				case "configmaps":
					if get, ok := action.(ktest.GetAction); ok && strings.HasPrefix(get.GetName(), "fleet-confirm-") {
						t.Fatalf("Console read a gateway proof: %v", action)
					}
				}
			}
		})
	}
}
