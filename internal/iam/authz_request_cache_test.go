package iam

import (
	"context"
	"reflect"
	"sync"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	dynamicfake "k8s.io/client-go/dynamic/fake"
)

func authorizationReadCounts(a *Authorizer) (bindings, roles int) {
	for _, action := range a.store.dyn.(*dynamicfake.FakeDynamicClient).Actions() {
		if action.GetVerb() == "list" && action.GetResource() == RoleBindingsGVR {
			bindings++
		}
		if action.GetVerb() == "get" && action.GetResource() == RolesGVR {
			roles++
		}
	}
	return
}

func TestRequestAuthorizationCacheSharesRoleReads(t *testing.T) {
	platform := scoped(ScopePlatform, ScopeGlobal)
	a := authorizerWith(role("reader", platform, "users.view"), binding("b", "reader", "bob", platform))
	ctx := WithRequestAuthorizationCache(context.Background())
	id := &Identity{Name: "bob", UID: "bob-uid", Groups: []string{"system:authenticated"}}
	permissions, err := a.PermissionsFor(ctx, id)
	if err != nil || !reflect.DeepEqual(permissions, []string{"users.view"}) {
		t.Fatalf("permissions = %v, error = %v", permissions, err)
	}
	var checks sync.WaitGroup
	for range 8 {
		checks.Go(func() {
			allowed, err := a.Authorize(ctx, id, listUsers)
			if err != nil || !allowed {
				t.Errorf("authorization = %v, error = %v", allowed, err)
			}
		})
	}
	checks.Wait()
	if bindings, roles := authorizationReadCounts(a); bindings != 1 || roles != 1 {
		t.Fatalf("binding lists = %d, role gets = %d; want one each", bindings, roles)
	}
}

func TestRequestAuthorizationCacheRefreshesOnNextRequest(t *testing.T) {
	platform := scoped(ScopePlatform, ScopeGlobal)
	reader := role("reader", platform, "users.view")
	a := authorizerWith(reader, binding("b", "reader", "bob", platform))
	id := &Identity{Name: "bob", UID: "bob-uid"}
	first := WithRequestAuthorizationCache(context.Background())
	if allowed, err := a.Authorize(first, id, listUsers); err != nil || !allowed {
		t.Fatalf("initial authorization = %v, error = %v", allowed, err)
	}
	changed := reader.DeepCopy()
	changed.Object["spec"] = map[string]any{"rules": []any{}, "uiPermissions": []any{}}
	if _, err := a.store.dyn.Resource(RolesGVR).Update(context.Background(), changed, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if allowed, err := a.Authorize(first, id, listUsers); err != nil || !allowed {
		t.Fatalf("same-request snapshot = %v, error = %v", allowed, err)
	}
	second := WithRequestAuthorizationCache(context.Background())
	if allowed, err := a.Authorize(second, id, listUsers); err != nil || allowed {
		t.Fatalf("next-request authorization = %v, error = %v; want denied", allowed, err)
	}
	if permissions, err := a.PermissionsFor(second, id); err != nil || len(permissions) != 0 {
		t.Fatalf("next-request permissions = %v, error = %v", permissions, err)
	}
	if bindings, roles := authorizationReadCounts(a); bindings != 2 || roles != 2 {
		t.Fatalf("binding lists = %d, role gets = %d; want two each", bindings, roles)
	}
}

func TestRequestAuthorizationCacheSeparatesCurrentIdentities(t *testing.T) {
	platform := scoped(ScopePlatform, ScopeGlobal)
	groupBinding := binding("team", "team-writer", "operators", platform)
	groupBinding.Object["spec"].(map[string]any)["subjects"].([]any)[0].(map[string]any)["kind"] = "Group"
	a := authorizerWith(
		role("bob-reader", platform, "bob.view"), role("team-writer", platform, "team.edit"),
		binding("bob", "bob-reader", "bob", platform), groupBinding,
	)
	ctx := WithRequestAuthorizationCache(context.Background())
	id := &Identity{Name: "bob", UID: "bob-uid", Groups: []string{"viewers"}}
	check := func(identity *Identity, want []string) {
		t.Helper()
		got, err := a.PermissionsFor(ctx, identity)
		if err != nil || !reflect.DeepEqual(got, want) {
			t.Fatalf("permissions for %#v = %v, error = %v; want %v", identity, got, err, want)
		}
	}
	check(id, []string{"bob.view"})
	check(&Identity{Name: "alice", UID: "alice-uid", Groups: []string{"viewers"}}, []string{})
	id.Groups[0] = "operators"
	check(id, []string{"bob.view", "team.edit"})
	id.Groups[0], id.UID = "viewers", "replacement-bob-uid"
	check(id, []string{"bob.view"})
	if bindings, roles := authorizationReadCounts(a); bindings != 4 || roles != 4 {
		t.Fatalf("binding lists = %d, role gets = %d; want four each", bindings, roles)
	}
}

func TestRequestAuthorizationCacheSeparatesAuthorizers(t *testing.T) {
	platform := scoped(ScopePlatform, ScopeGlobal)
	a := authorizerWith(role("reader", platform, "one.view"), binding("b", "reader", "bob", platform))
	b := authorizerWith(role("reader", platform, "two.view"), binding("b", "reader", "bob", platform))
	ctx := WithRequestAuthorizationCache(context.Background())
	id := &Identity{Name: "bob"}
	for authorizer, want := range map[*Authorizer]string{a: "one.view", b: "two.view"} {
		got, err := authorizer.PermissionsFor(ctx, id)
		if err != nil || !reflect.DeepEqual(got, []string{want}) {
			t.Fatalf("permissions = %v, error = %v; want %q", got, err, want)
		}
	}
}

func TestRequestAuthorizationCacheNormalizesAuthorizationIdentity(t *testing.T) {
	platform := scoped(ScopePlatform, ScopeGlobal)
	a := authorizerWith(role("reader", platform, "users.view"), binding("b", "reader", "bob", platform))
	ctx := WithRequestAuthorizationCache(context.Background())
	for _, identity := range []*Identity{
		{Name: "bob", UID: "bob-uid", Email: "bob@example.com", Groups: []string{"system:authenticated", "viewers"}},
		{Name: "bob", UID: "bob-uid", Groups: []string{"viewers", "system:authenticated", "viewers"}},
	} {
		if allowed, err := a.Authorize(ctx, identity, listUsers); err != nil || !allowed {
			t.Fatalf("authorization = %v, error = %v", allowed, err)
		}
	}
	if bindings, roles := authorizationReadCounts(a); bindings != 1 || roles != 1 {
		t.Fatalf("binding lists = %d, role gets = %d; want one each", bindings, roles)
	}
}
