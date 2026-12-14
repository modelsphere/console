package server

import (
	"encoding/json"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/router"
)

const legacyKeyPath = routerAPIPrefix + "/apikeys"

func TestA08KeyMigrationKeepsLegacyUntilNewKeyWorks(t *testing.T) {
	var legacyRequests, managedRequests atomic.Int32
	legacy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v1/models":
			writeJSON(w, http.StatusOK, map[string]any{"data": []map[string]string{{"id": "legacy-model"}, {"id": "legacy-extra"}}})
		case "/v1/chat/completions":
			legacyRequests.Add(1)
			writeJSON(w, http.StatusOK, "legacy gateway")
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(legacy.Close)

	var consumerCredential atomic.Value
	managed := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		managedRequests.Add(1)
		if r.URL.Path != "/v1/chat/completions" || r.Header.Get("Authorization") != consumerCredential.Load() {
			t.Error("managed gateway did not receive the issued Key's credential")
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		writeJSON(w, http.StatusOK, "managed gateway")
	}))
	t.Cleanup(managed.Close)

	s := fleetTestServerWithBackends(t, nil, managed.URL, legacy.URL, false)
	h := s.Handler()
	peer := New(s.cfg, s.kube, s.log, s.version)
	peer.SetIAM(s.store, s.signer, s.authn, s.authz)
	peerKeys := router.NewStore(s.kube, "console", "console-api-keys", s.log)
	if err := peer.CheckKeyMigration(t.Context(), peerKeys); err != nil {
		t.Fatal(err)
	}
	peer.EnableRouter(peerKeys)
	replicas := []http.Handler{h, peer.Handler()}

	admin := login(t, h, "admin", "admin-pw")
	bob := login(t, h, "bob", "bob-pw")
	migration := func(h http.Handler, body string, code int, phase string, count int) {
		t.Helper()
		method := "POST"
		if body == "" {
			method = "GET"
		}
		rec := do(h, method, keyMigrationPath, admin, body)
		requireKeyStatus(t, rec, code)
		if code != 200 {
			return
		}
		var status router.KeyMigrationStatus
		if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil || status.Phase != phase || status.LegacyKeys != count {
			t.Fatalf("migration status = %s, want %s with %d old keys", rec.Body, phase, count)
		}
	}
	createLegacy := func(name, fields string) createdKey {
		t.Helper()
		rec := do(h, "POST", legacyKeyPath, admin, `{"name":"`+name+`"`+fields+"}")
		requireKeyStatus(t, rec, 201)
		var key createdKey
		if err := json.Unmarshal(rec.Body.Bytes(), &key); err != nil || key.ID == "" || key.Value == "" {
			t.Fatalf("invalid legacy key response: %v", err)
		}
		return key
	}
	assertInventory := func(h http.Handler, count int) []struct {
		ID      string
		Expired bool
	} {
		t.Helper()
		rec := do(h, "GET", legacyKeyPath, admin, "")
		requireKeyStatus(t, rec, 200)
		var result struct {
			Items []struct {
				ID      string
				Expired bool
			}
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &result); err != nil || len(result.Items) != count {
			t.Fatalf("legacy inventory = %s, want %d records", rec.Body, count)
		}
		return result.Items
	}
	call := func(h http.Handler, key, model string, status int, body string) {
		t.Helper()
		rec := do(h, "POST", "/v1/chat/completions", key, `{"model":"`+model+`","messages":[]}`)
		requireKeyStatus(t, rec, status)
		if !strings.Contains(rec.Body.String(), body) {
			t.Fatalf("response = %s, want %q", rec.Body, body)
		}
	}

	limited := createLegacy("limited", `,"models":["legacy-model"]`)
	unlimited := createLegacy("unlimited", "")
	expired := createLegacy("expired", `,"expiresInDays":7`)
	ctx := t.Context()
	data, revision, err := s.kube.SecretVersioned(ctx, "console", "console-api-keys")
	if err != nil {
		t.Fatal(err)
	}
	var record router.Key
	if err := json.Unmarshal(data[expired.ID], &record); err != nil {
		t.Fatal(err)
	}
	past := time.Now().Add(-time.Hour)
	record.ExpiresAt = &past
	data[expired.ID], err = json.Marshal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err := s.kube.WriteSecret(ctx, "console", "console-api-keys", data, false, revision); err != nil {
		t.Fatal(err)
	}
	inventory := assertInventory(replicas[1], 3)
	expiredListed := false
	for _, item := range inventory {
		expiredListed = expiredListed || item.ID == expired.ID && item.Expired
	}
	if !expiredListed {
		t.Fatal("inventory omitted the expired key")
	}
	migration(h, "", 200, router.MigrationPrepared, 3)
	migration(h, `{"action":"retire"}`, 409, "", 0)
	requireKeyStatus(t, do(h, "POST", selfKeyPath, bob, `{"name":"early"}`), 404)
	requireKeyStatus(t, do(h, "GET", keyMigrationPath, bob, ""), 403)
	legacyList := do(replicas[1], "GET", "/v1/models", limited.Value, "")
	requireKeyStatus(t, legacyList, 200)
	if strings.Contains(legacyList.Body.String(), "legacy-extra") || !strings.Contains(legacyList.Body.String(), "legacy-model") {
		t.Fatalf("legacy allowlist is incorrect: %s", legacyList.Body)
	}
	call(h, limited.Value, "legacy-model", 200, "legacy gateway")
	call(h, unlimited.Value, "legacy-extra", 200, "legacy gateway")
	call(h, expired.Value, "legacy-model", 401, "expired_api_key")

	allowFleetUse(t, s, "bob", "fast")
	deadline := time.Now().Add(time.Hour).UTC().Format(time.RFC3339)
	begin := `{"action":"start","legacyUntil":"` + deadline + `"}`
	requireKeyStatus(t, do(h, "POST", keyMigrationPath, bob, begin), 403)
	migration(h, begin, 200, router.MigrationOverlap, 3)
	migration(replicas[1], begin, 200, router.MigrationOverlap, 3)
	withoutLegacy := *s.cfg
	withoutLegacy.Backends = nil
	badRollout := New(&withoutLegacy, s.kube, s.log, s.version)
	badRollout.SetIAM(s.store, s.signer, s.authn, s.authz)
	if err := badRollout.CheckKeyMigration(ctx, peerKeys); err == nil || !strings.Contains(err.Error(), "legacy inference backend") {
		t.Fatalf("overlap allowed removal of the legacy upstream: %v", err)
	}
	for _, replica := range replicas {
		requireKeyStatus(t, do(replica, "POST", legacyKeyPath, admin, `{"name":"blocked"}`), 409)
		assertInventory(replica, 3)
	}
	fresh := issueManagedFleetKey(t, h, bob, "fresh", "fleet-uid")
	publishManagedKey(t, s.fleetAccess, "bob-uid", fresh, 3)
	consumerCredential.Store("Bearer " + fresh.Value)
	for _, replica := range replicas {
		requireKeyStatus(t, do(replica, "GET", "/v1/models/fast-model", fresh.Value, ""), 200)
		call(replica, fresh.Value, "fast-model", 200, "managed gateway")
		call(replica, fresh.Value, "legacy-model", 403, "model_not_allowed")
		call(replica, limited.Value, "legacy-extra", 403, "model_not_allowed")
		call(replica, limited.Value, "legacy-model", 200, "legacy gateway")
		call(replica, unlimited.Value, "legacy-extra", 200, "legacy gateway")
	}
	requireKeyStatus(t, do(h, "DELETE", legacyKeyPath+"/"+fresh.ID, admin, ""), 404)
	requireKeyStatus(t, do(h, "DELETE", selfKeyPath+"/"+limited.ID, admin, ""), 404)

	migration(replicas[1], `{"action":"retire"}`, 200, router.MigrationRetired, 3)
	for _, replica := range replicas {
		for _, key := range []createdKey{limited, unlimited, expired} {
			requireKeyStatus(t, do(replica, "GET", "/v1/models", key.Value, ""), 401)
			call(replica, key.Value, "legacy-model", 401, "invalid_api_key")
		}
		call(replica, fresh.Value, "fast-model", 200, "managed gateway")
	}
	for _, key := range []createdKey{limited, unlimited, expired} {
		requireKeyStatus(t, do(h, "DELETE", legacyKeyPath+"/"+key.ID, admin, ""), 204)
	}
	restarted := New(s.cfg, s.kube, s.log, s.version)
	restarted.SetIAM(s.store, s.signer, s.authn, s.authz)
	restartKeys := router.NewStore(s.kube, "console", "console-api-keys", s.log)
	if err := restarted.CheckKeyMigration(ctx, restartKeys); err != nil {
		t.Fatal(err)
	}
	restarted.EnableRouter(restartKeys)
	for _, replica := range []http.Handler{h, replicas[1], restarted.Handler()} {
		assertInventory(replica, 0)
		migration(replica, "", 200, router.MigrationRetired, 0)
		migration(replica, begin, 409, "", 0)
		requireKeyStatus(t, do(replica, "GET", "/v1/models", unlimited.Value, ""), 401)
	}
	call(restarted.Handler(), fresh.Value, "fast-model", 200, "managed gateway")
	if legacyRequests.Load() != 6 || managedRequests.Load() != 5 {
		t.Fatalf("unexpected upstream traffic: legacy=%d managed=%d", legacyRequests.Load(), managedRequests.Load())
	}
}

func TestFleetPilotValidatesNamespaceAndAllowsDirectRetirementAfterLegacyCleanup(t *testing.T) {
	s := fleetTestServerWithBackends(t, nil, "http://managed.invalid", "http://legacy.invalid", false)
	ctx, h := t.Context(), s.Handler()
	admin := login(t, h, "admin", "admin-pw")
	start := `{"action":"start","legacyUntil":"` + time.Now().Add(time.Hour).UTC().Format(time.RFC3339) + `"}`
	fleet := s.cfg.Router.FleetAccess
	for _, namespace := range []string{"", "models,other", "missing"} {
		fleet.Namespace = namespace
		if err := s.CheckKeyMigration(ctx, s.keyStore); err == nil || !strings.Contains(err.Error(), "Fleet namespace") {
			t.Fatalf("invalid namespace %q: %v", namespace, err)
		}
		rec := do(h, "POST", keyMigrationPath, admin, start)
		requireKeyStatus(t, rec, 409)
	}
	fleet.Namespace = "models"

	allowFleetUse(t, s, "bob", "fast")
	if err := s.CheckKeyMigration(ctx, s.keyStore); err != nil {
		t.Fatalf("eligible owner prevented rollout: %v", err)
	}
	limited := issueKey(t, h, legacyKeyPath, admin, `{"name":"old","models":["fast-model"]}`)
	requireKeyStatus(t, do(h, "POST", keyMigrationPath, admin, `{"action":"retire"}`), 409)
	requireKeyStatus(t, do(h, "DELETE", legacyKeyPath+"/"+limited.ID, admin, ""), 204)
	requireKeyStatus(t, do(h, "GET", "/v1/models", limited.Value, ""), 401)
	requireKeyStatus(t, do(h, "POST", keyMigrationPath, admin, `{"action":"retire"}`), 200)
	bob := login(t, h, "bob", "bob-pw")
	fresh := issueManagedFleetKey(t, h, bob, "first managed", "fleet-uid")
	if _, err := s.keyStore.Verify(ctx, fresh.Value); err != nil {
		t.Fatal(err)
	}
	requireKeyStatus(t, do(h, "GET", "/v1/models", limited.Value, ""), 401)
}

func testConsumerCRD() *unstructured.Unstructured {
	field := func(kind string) map[string]any { return map[string]any{"type": kind} }
	section := func(status bool) map[string]any {
		properties := map[string]any{"name": field("string"), "fleet": field("string")}
		if status {
			properties["accepted"] = field("boolean")
		}
		return map[string]any{"properties": map[string]any{"models": map[string]any{"type": "array", "items": map[string]any{"properties": properties}}}}
	}
	return &unstructured.Unstructured{Object: map[string]any{"apiVersion": "apiextensions.k8s.io/v1", "kind": "CustomResourceDefinition", "metadata": map[string]any{"name": "apiconsumers.routing.modelsphere.dev"}, "spec": map[string]any{"versions": []any{map[string]any{"name": "v1alpha1", "served": true, "schema": map[string]any{"openAPIV3Schema": map[string]any{"properties": map[string]any{"spec": section(false), "status": section(true)}}}}}}}}
}

func TestFleetPilotRefusesCredentialOnlyCRD(t *testing.T) {
	s := fleetTestServerWithBackends(t, nil, "http://higress-gateway.higress-system.svc", "http://legacy", false)
	crd := testConsumerCRD()
	crd.Object["spec"] = map[string]any{"versions": []any{map[string]any{"name": "v1alpha1", "served": true}}}
	if _, err := s.kube.Dynamic().Resource(consumerCRDGVR).Update(t.Context(), crd, meta.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	if err := s.CheckKeyMigration(t.Context(), s.keyStore); err == nil || !strings.Contains(err.Error(), "spec.models") {
		t.Fatalf("unexpected preflight result: %v", err)
	}
}
