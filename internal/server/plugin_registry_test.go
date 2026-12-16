package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"strings"
	"testing"

	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/pluginregistry"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// staticPluginRegistry is the read side of Registrations with no informer.
type staticPluginRegistry struct {
	entries    []*pluginregistry.Entry
	standalone []pluginregistry.Route
	ready      bool
}

func (r *staticPluginRegistry) Entries() []*pluginregistry.Entry         { return r.entries }
func (r *staticPluginRegistry) StandaloneRoutes() []pluginregistry.Route { return r.standalone }
func (r *staticPluginRegistry) Ready() bool                              { return r.ready }
func (r *staticPluginRegistry) Run(context.Context)                      {}

// registeredEntry builds the snapshot the CR observer would publish for one
// installed release: frontend files and one authenticated API route.
func registeredEntry(t *testing.T, upstream *url.URL) *pluginregistry.Entry {
	t.Helper()
	host, portText, err := net.SplitHostPort(upstream.Host)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	return &pluginregistry.Entry{
		Plugin: pluginapi.Plugin{
			ObjectMeta: metav1.ObjectMeta{Name: "modelsphere.dev--example"},
			Status: pluginapi.PluginStatus{
				PluginMeta:     &pluginapi.PluginMeta{Name: "example", Group: "modelsphere.dev", APIVersion: "v1", Version: "1.0.0"},
				FrontendStatus: &pluginapi.FrontendStatus{Distributed: true, EntryURL: "/plugins/modelsphere.dev--example/index.js"},
			},
		},
		Files: map[string][]byte{"index.js": []byte("registered entry"), "index.css": []byte("body{}")},
		Routes: []pluginregistry.Route{{Spec: iam.ReverseProxySpec{
			Matcher:    iam.ReverseProxyMatcher{Path: "/api/example/*"},
			Upstream:   iam.ReverseProxyUpstream{Scheme: upstream.Scheme, Host: host, Port: int32(port)},
			Directives: iam.ReverseProxyDirectives{AuthProxy: true},
		}}},
	}
}

func TestBackendOnlyPluginOmittedFromIndexButRoutesAPI(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte("ok:" + r.URL.Path))
	}))
	defer backend.Close()
	upstream, err := url.Parse(backend.URL)
	if err != nil {
		t.Fatal(err)
	}
	entry := registeredEntry(t, upstream)
	entry.Plugin.Status.FrontendStatus = nil
	entry.Files = nil
	entry.ContentHash = ""

	_, handler, adminToken, _ := pluginRegistryServer(t, entry)

	indexResp := do(handler, "GET", "/plugins/index.json", "", "")
	if indexResp.Code != http.StatusOK || strings.TrimSpace(indexResp.Body.String()) != "[]" {
		t.Fatalf("expected empty SPA plugin index for backend-only plugin, got %d %s", indexResp.Code, indexResp.Body.String())
	}

	apiResp := do(handler, "GET", "/api/example/ping", adminToken, "")
	if apiResp.Code != http.StatusOK || apiResp.Body.String() != "ok:/api/example/ping" {
		t.Fatalf("expected backend-only plugin API route to work, got %d %s", apiResp.Code, apiResp.Body.String())
	}
}

func pluginRegistryServer(t *testing.T, entries ...*pluginregistry.Entry) (*Server, http.Handler, string, string) {
	t.Helper()
	registry := &staticPluginRegistry{entries: entries, ready: true}
	srv := testServer(t)
	srv.SetPluginRegistry(registry)
	handler := srv.Handler()
	return srv, handler, login(t, handler, "admin", "admin-pw"), login(t, handler, "bob", "bob-pw")
}

func TestRegisteredPluginServesIndexAssetsAndBackend(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "upstream %s", r.URL.Path)
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	_, handler, admin, bob := pluginRegistryServer(t, registeredEntry(t, target))

	index := do(handler, "GET", "/plugins/index.json", admin, "")
	if index.Code != http.StatusOK {
		t.Fatalf("index: %d %s", index.Code, index.Body.String())
	}
	var plugins []pluginManifest
	if err := json.Unmarshal(index.Body.Bytes(), &plugins); err != nil {
		t.Fatal(err)
	}
	if len(plugins) != 1 || plugins[0].ID != "example" || plugins[0].Entry != "/plugins/modelsphere.dev--example/index.js" {
		t.Fatalf("index = %+v", plugins)
	}
	if len(plugins[0].Styles) != 1 || plugins[0].Styles[0] != "/plugins/modelsphere.dev--example/index.css" {
		t.Fatalf("styles = %v", plugins[0].Styles)
	}
	if plugins[0].Backend == nil || plugins[0].Backend.Name != "example" || plugins[0].Backend.Prefix != "/api/example" {
		t.Fatalf("backend = %+v", plugins[0].Backend)
	}

	asset := do(handler, "GET", "/plugins/modelsphere.dev--example/index.js", "", "")
	if asset.Code != http.StatusOK || asset.Body.String() != "registered entry" {
		t.Fatalf("asset: %d %q", asset.Code, asset.Body.String())
	}

	if unauthorized := do(handler, "GET", "/api/example/ping", "", ""); unauthorized.Code != http.StatusUnauthorized {
		t.Fatalf("anonymous backend request: %d", unauthorized.Code)
	}
	if forbidden := do(handler, "GET", "/api/example/ping", bob, ""); forbidden.Code != http.StatusForbidden {
		t.Fatalf("unauthorized backend request: %d %s", forbidden.Code, forbidden.Body.String())
	}
	allowed := do(handler, "GET", "/api/example/ping", admin, "")
	if allowed.Code != http.StatusOK || allowed.Body.String() != "upstream /api/example/ping" {
		t.Fatalf("backend: %d %q", allowed.Code, allowed.Body.String())
	}
}

func TestRevokedRegistrationStopsServingRoutesAndAssets(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "upstream")
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	registry := &staticPluginRegistry{entries: []*pluginregistry.Entry{registeredEntry(t, target)}, ready: true}
	srv := testServer(t)
	srv.SetPluginRegistry(registry)
	handler := srv.Handler()
	admin := login(t, handler, "admin", "admin-pw")

	if response := do(handler, "GET", "/api/example/ping", admin, ""); response.Code != http.StatusOK {
		t.Fatalf("backend before revocation: %d", response.Code)
	}
	registry.entries = nil

	index := do(handler, "GET", "/plugins/index.json", admin, "")
	if strings.Contains(index.Body.String(), "example") {
		t.Fatalf("revoked plugin remains in the index: %s", index.Body.String())
	}
	if asset := do(handler, "GET", "/plugins/modelsphere.dev--example/index.js", "", ""); asset.Code != http.StatusNotFound {
		t.Fatalf("revoked asset: %d", asset.Code)
	}
	if backend := do(handler, "GET", "/api/example/ping", admin, ""); backend.Code != http.StatusNotFound {
		t.Fatalf("revoked backend route: %d", backend.Code)
	}
}

func TestCapabilitiesIncludeRegisteredBackend(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	_, handler, admin, _ := pluginRegistryServer(t, registeredEntry(t, target))

	response := do(handler, "GET", "/oapis/console.modelsphere.dev/v1alpha1/capabilities", admin, "")
	if response.Code != http.StatusOK {
		t.Fatalf("capabilities: %d %s", response.Code, response.Body.String())
	}
	var capabilities map[string]backendCapability
	if err := json.Unmarshal(response.Body.Bytes(), &capabilities); err != nil {
		t.Fatal(err)
	}
	if !capabilities["example"].Configured || !capabilities["example"].CanRead {
		t.Fatalf("capabilities = %+v", capabilities)
	}
}

func TestReadinessWaitsForRegistrations(t *testing.T) {
	registry := &staticPluginRegistry{}
	srv := testServer(t)
	srv.SetPluginRegistry(registry)
	handler := srv.Handler()

	if response := do(handler, "GET", "/readyz", "", ""); response.Code != http.StatusServiceUnavailable {
		t.Fatalf("readyz while loading: %d", response.Code)
	}
	registry.ready = true
	if response := do(handler, "GET", "/readyz", "", ""); response.Code != http.StatusOK {
		t.Fatalf("readyz after sync: %d", response.Code)
	}
}

func TestContentAddressedPluginAssetsAndCandidatesIndex(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) {}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	entry := registeredEntry(t, target)
	entry.ContentHash = "sha256-abcdef0123456789"
	entry.Plugin.Status.FrontendStatus.EntryURL = "/plugins/modelsphere.dev/v1/example/sha256-abcdef0123456789/index.js"
	entry.Files["candidates.json"] = []byte(`["bg-primary","text-foreground"]`)
	_, handler, admin, _ := pluginRegistryServer(t, entry)

	index := do(handler, "GET", "/plugins/index.json", admin, "")
	if index.Code != http.StatusOK {
		t.Fatalf("index: %d %s", index.Code, index.Body.String())
	}
	var plugins []pluginManifest
	if err := json.Unmarshal(index.Body.Bytes(), &plugins); err != nil {
		t.Fatal(err)
	}
	wantEntry := "/plugins/modelsphere.dev/v1/example/sha256-abcdef0123456789/index.js"
	wantCandidates := "/plugins/modelsphere.dev/v1/example/sha256-abcdef0123456789/candidates.json"
	if len(plugins) != 1 || plugins[0].Entry != wantEntry || plugins[0].Candidates != wantCandidates {
		t.Fatalf("plugins = %+v", plugins)
	}

	asset := do(handler, "GET", wantEntry, "", "")
	if asset.Code != http.StatusOK || asset.Body.String() != "registered entry" {
		t.Fatalf("content-addressed asset: %d %q", asset.Code, asset.Body.String())
	}
	if cc := asset.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Fatalf("Cache-Control = %q, want immutable", cc)
	}
	cand := do(handler, "GET", wantCandidates, "", "")
	if cand.Code != http.StatusOK || cand.Body.String() != `["bg-primary","text-foreground"]` {
		t.Fatalf("candidates: %d %q", cand.Code, cand.Body.String())
	}
	if wrongHash := do(handler, "GET", "/plugins/modelsphere.dev/v1/example/sha256-wrong/index.js", "", ""); wrongHash.Code != http.StatusNotFound {
		t.Fatalf("wrong hash should 404, got %d", wrongHash.Code)
	}
}

func TestReverseProxyFullDirectivesAndSkipAuth(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("X-Remove-Me", "secret")
		fmt.Fprintf(w, `{"method":%q,"path":%q,"query":%q,"custom":%q,"dropped":%q,"body":"hello-old"}`,
			r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("X-Injected"), r.Header.Get("X-Drop-Header"))
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	entry := registeredEntry(t, target)
	entry.Routes = []pluginregistry.Route{
		{
			ObjectMeta: metav1.ObjectMeta{Name: "example-rewrite"},
			Spec: iam.ReverseProxySpec{
				Matcher:  iam.ReverseProxyMatcher{Method: "*", Path: "/api/example/*"},
				Upstream: entry.Routes[0].Spec.Upstream,
				Directives: iam.ReverseProxyDirectives{
					AuthProxy:       true,
					StripPathPrefix: "/api/example",
					StripPathSuffix: "/tail",
					HeaderUp:        []string{"X-Injected ok", "-X-Drop-*"},
					HeaderDown:      []string{"-X-Remove-*", "X-Added yes"},
					Rewrite:         []iam.ReverseProxyRewriteRule{{From: "^/v1/(.*)$", To: "/v2/$1"}},
					Replace:         []iam.ReverseProxyReplaceRule{{From: "old", To: "new"}},
				},
			},
		},
		{
			ObjectMeta: metav1.ObjectMeta{Name: "example-public"},
			Spec: iam.ReverseProxySpec{
				Matcher:    iam.ReverseProxyMatcher{Method: "GET", Path: "/api/public-plugin/*"},
				Upstream:   entry.Routes[0].Spec.Upstream,
				Directives: iam.ReverseProxyDirectives{SkipAuthentication: true, StripPathPrefix: "/api/public-plugin"},
			},
		},
		{
			ObjectMeta: metav1.ObjectMeta{Name: "example-down"},
			Spec: iam.ReverseProxySpec{
				Matcher:    iam.ReverseProxyMatcher{Method: "GET", Path: "/api/down/*"},
				Upstream:   entry.Routes[0].Spec.Upstream,
				Directives: iam.ReverseProxyDirectives{AuthProxy: true},
			},
			Status: iam.ReverseProxyStatus{State: iam.ReverseProxyStateUnavailable},
		},
	}
	_, handler, admin, _ := pluginRegistryServer(t, entry)

	req := httptest.NewRequest("GET", "/api/example/v1/items/tail?k=old", nil)
	req.Header.Set("Authorization", "Bearer "+admin)
	req.Header.Set("X-Drop-Header", "bye")
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("directives proxy: %d %s", rec.Code, rec.Body.String())
	}
	if rec.Header().Get("X-Remove-Me") != "" || rec.Header().Get("X-Added") != "yes" {
		t.Fatalf("HeaderDown failed: %v", rec.Header())
	}
	body := rec.Body.String()
	if !strings.Contains(body, `"path":"/v2/items"`) || !strings.Contains(body, `"query":"k=new"`) || !strings.Contains(body, `"custom":"ok"`) || !strings.Contains(body, `"dropped":""`) || !strings.Contains(body, `"body":"hello-new"`) {
		t.Fatalf("unexpected rewritten response: %s", body)
	}

	// skipAuthentication under /api/ works without login token.
	pub := do(handler, "GET", "/api/public-plugin/health", "", "")
	if pub.Code != http.StatusOK || !strings.Contains(pub.Body.String(), `"path":"/health"`) {
		t.Fatalf("skipAuth under /api/ failed: %d %s", pub.Code, pub.Body.String())
	}
	// Traversal on skipAuth is rejected.
	trav := do(handler, "GET", "/api/public-plugin/%2e%2e/secret", "", "")
	if trav.Code != http.StatusBadRequest {
		t.Fatalf("traversal on skipAuth got %d, want 400", trav.Code)
	}
	// Unavailable ReverseProxy returns 503.
	down := do(handler, "GET", "/api/down/test", admin, "")
	if down.Code != http.StatusServiceUnavailable {
		t.Fatalf("unavailable ReverseProxy got %d, want 503", down.Code)
	}
}

func TestStandaloneSwissReverseProxyRoutingAndCapabilities(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprintf(w, `{"path":%q,"auth":%q,"user":%q,"groups":%q}`,
			r.URL.Path, r.Header.Get("Authorization"), r.Header.Get("X-Remote-User"), strings.Join(r.Header.Values("X-Remote-Group"), ","))
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, portText, err := net.SplitHostPort(target.Host)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}

	registry := &staticPluginRegistry{
		ready: true,
		standalone: []pluginregistry.Route{{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "modelsphere-console-swiss",
				Namespace: "console-system",
				Labels:    map[string]string{reverseProxyBackendLabel: "swiss"},
			},
			Spec: iam.ReverseProxySpec{
				Matcher:  iam.ReverseProxyMatcher{Method: "*", Path: "/oapis/swiss.modelsphere.dev/v1alpha1/*"},
				Upstream: iam.ReverseProxyUpstream{Scheme: target.Scheme, Host: host, Port: int32(port)},
				Directives: iam.ReverseProxyDirectives{
					AuthProxy: true,
					Rewrite:   []iam.ReverseProxyRewriteRule{{From: `^/oapis/swiss\.modelsphere\.dev/v1alpha1(/.*)?$`, To: "/api$1"}},
					HeaderUp:  []string{"Authorization Bearer test-swiss-proxy-key"},
				},
			},
		}},
	}
	srv := testServer(t)
	srv.SetPluginRegistry(registry)
	handler := srv.Handler()
	admin := login(t, handler, "admin", "admin-pw")
	bob := login(t, handler, "bob", "bob-pw")

	// Unauthenticated request is rejected.
	if unauth := do(handler, "GET", "/oapis/swiss.modelsphere.dev/v1alpha1/catalog", "", ""); unauth.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated swiss request got %d, want 401", unauth.Code)
	}
	// User without backends/swiss permission is forbidden.
	if forbidden := do(handler, "GET", "/oapis/swiss.modelsphere.dev/v1alpha1/catalog", bob, ""); forbidden.Code != http.StatusForbidden {
		t.Fatalf("bob swiss request got %d, want 403", forbidden.Code)
	}
	// Admin request is rewritten to /api/*, swaps Authorization to proxyKey, and forwards X-Remote-User.
	ok := do(handler, "GET", "/oapis/swiss.modelsphere.dev/v1alpha1/catalog", admin, "")
	if ok.Code != http.StatusOK {
		t.Fatalf("admin swiss request got %d: %s", ok.Code, ok.Body.String())
	}
	body := ok.Body.String()
	if !strings.Contains(body, `"path":"/api/catalog"`) ||
		!strings.Contains(body, `"auth":"Bearer test-swiss-proxy-key"`) ||
		!strings.Contains(body, `"user":"admin"`) {
		t.Fatalf("unexpected swiss upstream payload: %s", body)
	}

	// Legacy /api/deploy/* compatibility alias routes through the same ReverseProxy and RBAC.
	if unauth := do(handler, "GET", "/api/deploy/profile", "", ""); unauth.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated legacy /api/deploy request got %d, want 401", unauth.Code)
	}
	if forbidden := do(handler, "GET", "/api/deploy/profile", bob, ""); forbidden.Code != http.StatusForbidden {
		t.Fatalf("bob legacy /api/deploy request got %d, want 403", forbidden.Code)
	}
	legacyOK := do(handler, "GET", "/api/deploy/profile?catalogRefs=false", admin, "")
	if legacyOK.Code != http.StatusOK {
		t.Fatalf("admin legacy /api/deploy request got %d: %s", legacyOK.Code, legacyOK.Body.String())
	}
	if legacyOK.Header().Get("Deprecation") != "true" {
		t.Fatalf("legacy /api/deploy response missing Deprecation: true header: %+v", legacyOK.Header())
	}
	legacyBody := legacyOK.Body.String()
	if !strings.Contains(legacyBody, `"path":"/api/profile"`) ||
		!strings.Contains(legacyBody, `"auth":"Bearer test-swiss-proxy-key"`) ||
		!strings.Contains(legacyBody, `"user":"admin"`) {
		t.Fatalf("unexpected legacy /api/deploy upstream payload: %s", legacyBody)
	}

	// Capabilities surface standalone swiss ReverseProxy as configured + readable/writable for admin.
	capsResp := do(handler, "GET", "/oapis/console.modelsphere.dev/v1alpha1/capabilities", admin, "")
	if capsResp.Code != http.StatusOK {
		t.Fatalf("capabilities got %d: %s", capsResp.Code, capsResp.Body.String())
	}
	var caps map[string]backendCapability
	if err := json.Unmarshal(capsResp.Body.Bytes(), &caps); err != nil {
		t.Fatal(err)
	}
	if !caps["swiss"].Configured || !caps["swiss"].CanRead || !caps["swiss"].CanWrite {
		t.Fatalf("swiss capability = %+v, want configured+read+write", caps["swiss"])
	}
}

func TestReverseProxyRegexReplaceBodyAndSkipsSSE(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/stream" {
			w.Header().Set("Content-Type", "text/event-stream")
			_, _ = w.Write([]byte("data: /assets/keep.js\n\n"))
			return
		}
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write([]byte(`<script src="/assets/app.js"></script>`))
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, portText, err := net.SplitHostPort(target.Host)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	registry := &staticPluginRegistry{
		ready: true,
		standalone: []pluginregistry.Route{{
			ObjectMeta: metav1.ObjectMeta{Name: "regex-proxy", Namespace: "console-system"},
			Spec: iam.ReverseProxySpec{
				Matcher:  iam.ReverseProxyMatcher{Method: "GET", Path: "/oapis/regex.modelsphere.dev/v1/*"},
				Upstream: iam.ReverseProxyUpstream{Scheme: target.Scheme, Host: host, Port: int32(port)},
				Directives: iam.ReverseProxyDirectives{
					SkipAuthentication: true,
					StripPathPrefix:    "/oapis/regex.modelsphere.dev/v1",
					Replace:            []iam.ReverseProxyReplaceRule{{From: `/assets/([a-z]+\.js)`, To: "/plugin/$1"}},
				},
			},
		}},
	}
	srv := testServer(t)
	srv.SetPluginRegistry(registry)
	handler := srv.Handler()

	htmlResp := do(handler, "GET", "/oapis/regex.modelsphere.dev/v1/page", "", "")
	if htmlResp.Code != http.StatusOK || !strings.Contains(htmlResp.Body.String(), `/plugin/app.js`) {
		t.Fatalf("regex body replace got %d: %s", htmlResp.Code, htmlResp.Body.String())
	}
	sseResp := do(handler, "GET", "/oapis/regex.modelsphere.dev/v1/stream", "", "")
	if sseResp.Code != http.StatusOK || !strings.Contains(sseResp.Body.String(), `/assets/keep.js`) {
		t.Fatalf("SSE stream must bypass whole-body replace, got %d: %s", sseResp.Code, sseResp.Body.String())
	}
}
