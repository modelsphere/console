package server

import (
	"encoding/base64"
	"net/http"
	"strings"
	"testing"
	"testing/fstest"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"

	"github.com/modelsphere/console/internal/config"
)

type seenRequest struct {
	method, path, query, body string
	header                    http.Header
}

func gatewayObjects(t *testing.T) []runtime.Object {
	t.Helper()
	return []runtime.Object{
		&unstructured.Unstructured{Object: map[string]any{
			"apiVersion": "v1", "kind": "ConfigMap",
			"metadata": map[string]any{"name": "site-profile", "namespace": "llm"},
			"data":     map[string]any{"profile.yaml": "name: llm\nroute:\n  nginxConfigMap: llm/openresty-conf\n  nginxService: llm/openresty\n  auth:\n    secretRef: llm/openresty-keys\n"},
		}},
		&unstructured.Unstructured{Object: map[string]any{
			"apiVersion": "v1", "kind": "ConfigMap",
			"metadata": map[string]any{"name": "openresty-conf", "namespace": "llm"},
			"data": map[string]any{
				"session_route_kimi-k2.6.conf":   "set $route \"kimi-k2.6\";\n",
				"session_route_llm-gateway.conf": "peers_by_model = {}\n",
			},
		}},
		&unstructured.Unstructured{Object: map[string]any{
			"apiVersion": "v1", "kind": "Secret",
			"metadata": map[string]any{"name": "openresty-keys", "namespace": "llm"},
			"data":     map[string]any{"keys": base64.StdEncoding.EncodeToString([]byte("gw-key-1:alice,gw-key-2:bob"))},
		}},
	}
}

func TestLegacyStaticBackendProxyRoutesAreRemoved(t *testing.T) {
	cfg := &config.Config{
		Backends: []config.Backend{
			{Name: "llm", Prefix: "/api/llm", Gateway: &config.Gateway{Profile: "llm/site-profile"}},
		},
	}
	srv := testServerWithConfig(t, cfg, gatewayObjects(t)...)
	srv.SetWeb(fstest.MapFS{"index.html": {Data: []byte("<html>SPA</html>")}})
	h := srv.Handler()
	admin := login(t, h, "admin", "admin-pw")

	for _, legacy := range []string{
		"/api/llm/v1/models",
		"/api/llm/routes",
		"/api/llm/route-options",
		"/api/deploy/catalog",
		"/api/me",
		"/api/iam/users",
		"/api/router/apikeys",
	} {
		rec := do(h, "GET", legacy, admin, "")
		if rec.Code != http.StatusNotFound || !strings.HasPrefix(rec.Header().Get("Content-Type"), "application/json") {
			t.Errorf("%s: got %d %q (%s), want JSON 404", legacy, rec.Code, rec.Header().Get("Content-Type"), rec.Body.String())
		}
	}
}
