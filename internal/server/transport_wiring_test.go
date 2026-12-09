package server

import (
	"crypto/tls"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/pluginregistry"
	"github.com/modelsphere/console/internal/router"
)

func transportWiringServer(t *testing.T, kube *cluster.Kube, endpoint string, enabled bool) *Server {
	t.Helper()
	cfg := &config.Config{
		Backends: []config.Backend{{Name: "llm", URL: endpoint}},
		Router:   config.Router{Backend: "llm"},
	}
	cfg.Server.Auth.Disabled = true
	log := slog.New(slog.DiscardHandler)
	srv := New(cfg, kube, log, "test")
	var store *iam.Store
	if kube != nil {
		store = iam.NewStore(kube.Dynamic())
	}
	signer := iam.NewSigner("https://issuer.test", "secret", time.Hour)
	srv.SetIAM(store, signer, iam.NewAuthenticator(store, signer, log), iam.NewAuthorizer(store))
	if enabled {
		srv.EnableRouter(nil)
	}
	t.Cleanup(func() {
		if rt, ok := srv.gatewayTransport.(interface{ CloseIdleConnections() }); ok {
			rt.CloseIdleConnections()
		}
		for _, rt := range srv.proxyTransports.cache {
			if closer, ok := rt.(interface{ CloseIdleConnections() }); ok {
				closer.CloseIdleConnections()
			}
		}
	})
	return srv
}

func TestServiceTransportProductionWiring(t *testing.T) {
	var lookups atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/api/v1/namespaces/llm/services/gateway" {
			t.Errorf("unexpected Kubernetes request: %s %s", r.Method, r.URL.Path)
			http.NotFound(w, r)
			return
		}
		lookups.Add(1)
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, `{"apiVersion":"v1","kind":"Service","metadata":{"name":"gateway","namespace":"llm"},"spec":{"ports":[{"port":8080}]}}`)
	}))
	defer api.Close()
	kubeconfig := filepath.Join(t.TempDir(), "kubeconfig")
	if err := os.WriteFile(kubeconfig, []byte(fmt.Sprintf(`{"apiVersion":"v1","kind":"Config","clusters":[{"name":"test","cluster":{"server":%q}}],"contexts":[{"name":"test","context":{"cluster":"test"}}],"current-context":"test"}`, api.URL)), 0600); err != nil {
		t.Fatal(err)
	}
	kube, err := cluster.NewKube(kubeconfig, "")
	if err != nil {
		t.Fatal(err)
	}
	original := http.DefaultTransport
	var fallbacks atomic.Int32
	http.DefaultTransport = routeOptionsTransport(func(*http.Request) (*http.Response, error) {
		fallbacks.Add(1)
		return nil, fmt.Errorf("unexpected default transport fallback")
	})
	t.Cleanup(func() { http.DefaultTransport = original })
	for _, tc := range []struct {
		name    string
		path    string
		enabled bool
	}{
		{"model index", routerAPIPrefix + "/routes", false},
		{"route options", routerAPIPrefix + "/route-options", false},
		{"enabled router", "/v1/chat/completions", true},
		{"lazy session router", "/v1/chat/completions", false},
		{"plugin reverse proxy", "/api/example/ping", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := transportWiringServer(t, kube, "http://gateway.llm.svc:8080/model", tc.enabled)
			if tc.name == "plugin reverse proxy" {
				upstream, err := url.Parse("http://gateway.llm.svc:8080")
				if err != nil {
					t.Fatal(err)
				}
				srv.SetPluginRegistry(&staticPluginRegistry{entries: []*pluginregistry.Entry{registeredEntry(t, upstream)}, ready: true})
				external := iam.ReverseProxyUpstream{Scheme: "http", Host: "example.invalid", Port: 80}
				first, err := srv.proxyTransports.get(external, kube)
				if err != nil {
					t.Fatal(err)
				}
				second, err := srv.proxyTransports.get(external, kube)
				if err != nil || first != second {
					t.Fatalf("local external transport was not cached: %v", err)
				}
			}
			method, body := http.MethodGet, ""
			if strings.HasPrefix(tc.path, "/v1/") {
				method, body = http.MethodPost, `{"model":"test"}`
			}
			req := httptest.NewRequest(method, tc.path, strings.NewReader(body))
			req.Header.Set(router.RouteHeader, "model")
			rec := httptest.NewRecorder()
			before := lookups.Load()
			srv.Handler().ServeHTTP(rec, req)
			if rec.Code != http.StatusBadGateway {
				t.Fatalf("status = %d, want 502; body %s", rec.Code, rec.Body.String())
			}
			if got := lookups.Load() - before; got != 1 {
				t.Fatalf("Kubernetes Service lookups = %d, want 1; body %s", got, rec.Body.String())
			}
			if tc.name == "model index" && !strings.Contains(rec.Body.String(), "has no pod selector") {
				t.Fatalf("existing selectorless Service limitation was lost: %s", rec.Body.String())
			}
		})
	}
	if got := fallbacks.Load(); got != 0 {
		t.Fatalf("default transport fallback calls = %d, want 0", got)
	}
}

func TestGatewayTransportCapturedAtConstruction(t *testing.T) {
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/model/v1/models":
			fmt.Fprint(w, `{"data":[{"id":"test-model"}]}`)
		case "/model/_route_opts":
			if r.Header.Get("Cookie") != "" || r.Header.Get("Authorization") != "" || r.Header.Get("X-Remote-User") != "" {
				t.Error("route catalog forwarded credentials")
			}
			fmt.Fprint(w, routeOptionsFixture)
		case "/model/v1/chat/completions":
			if r.Header.Get(router.RouteHeader) != "" || r.Header.Get("Cookie") != "" {
				t.Error("inference forwarded private routing or cookie headers")
			}
			fmt.Fprint(w, `{"id":"completion"}`)
		default:
			t.Errorf("unexpected gateway path: %s", r.URL.Path)
			http.NotFound(w, r)
		}
	}))
	defer upstream.Close()
	original := http.DefaultTransport
	defer func() { http.DefaultTransport = original }()
	for _, enabled := range []bool{false, true} {
		t.Run(fmt.Sprintf("enabled=%t", enabled), func(t *testing.T) {
			http.DefaultTransport = original
			srv := transportWiringServer(t, nil, upstream.URL+"/model", enabled)
			http.DefaultTransport = routeOptionsTransport(func(*http.Request) (*http.Response, error) {
				return nil, fmt.Errorf("transport was not captured by production constructor")
			})
			h := srv.Handler()
			for _, path := range []string{routerAPIPrefix + "/routes", routerAPIPrefix + "/route-options", "/v1/chat/completions"} {
				method, body := http.MethodGet, ""
				if strings.HasPrefix(path, "/v1/") {
					method, body = http.MethodPost, `{"model":"test-model"}`
				}
				req := httptest.NewRequest(method, path, strings.NewReader(body))
				req.Header.Set(router.RouteHeader, "model")
				req.Header.Set("Cookie", "session=private")
				req.Header.Set("X-Remote-User", "forged")
				rec := httptest.NewRecorder()
				h.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					t.Fatalf("%s = %d %s", path, rec.Code, rec.Body.String())
				}
				if path == routerAPIPrefix+"/route-options" && rec.Body.String() != routeOptionsFixture {
					t.Fatalf("route options changed: %s", rec.Body.String())
				}
				if path == routerAPIPrefix+"/routes" && !strings.Contains(rec.Body.String(), "test-model") {
					t.Fatalf("model catalog changed: %s", rec.Body.String())
				}
			}
		})
	}
}

func TestReverseProxyTransportTLSAndCache(t *testing.T) {
	upstream := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "trusted")
	}))
	defer upstream.Close()
	u, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, portText, err := net.SplitHostPort(u.Host)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	pool := &transportPool{}
	t.Cleanup(func() {
		for _, rt := range pool.cache {
			(&http.Client{Transport: rt}).CloseIdleConnections()
		}
	})
	base := iam.ReverseProxyUpstream{Scheme: "https", Host: host, Port: int32(port)}
	cert := pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: upstream.Certificate().Raw})
	trusted := base
	trusted.CABundle = base64.StdEncoding.EncodeToString(cert)
	insecure := base
	insecure.InsecureSkipVerify = true
	var trustedTransport http.RoundTripper
	for _, tc := range []struct {
		name     string
		upstream iam.ReverseProxyUpstream
		wantErr  bool
	}{
		{"default rejects self-signed", base, true},
		{"trusted bundle", trusted, false},
		{"explicit insecure", insecure, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rt, err := pool.get(tc.upstream, nil)
			if err != nil {
				t.Fatal(err)
			}
			client := &http.Client{Transport: rt, Timeout: 5 * time.Second}
			defer client.CloseIdleConnections()
			resp, err := client.Get(upstream.URL)
			if tc.wantErr {
				if err == nil {
					resp.Body.Close()
					t.Fatal("default transport trusted self-signed certificate")
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(resp.Body)
			resp.Body.Close()
			if err != nil || string(body) != "trusted" {
				t.Fatalf("body = %q, %v", body, err)
			}
			cached, err := pool.get(tc.upstream, nil)
			if err != nil || cached != rt {
				t.Fatalf("cache did not reuse identical settings: %v", err)
			}
			if tc.name == "trusted bundle" {
				trustedTransport = rt
			} else if rt == trustedTransport {
				t.Fatal("different TLS settings shared a transport")
			}
			if cfg := rt.(*http.Transport).TLSClientConfig; cfg.MinVersion != tls.VersionTLS12 {
				t.Fatalf("minimum TLS version = %d, want TLS 1.2", cfg.MinVersion)
			}
		})
	}
	for _, bundle := range []string{"not-base64", base64.StdEncoding.EncodeToString([]byte("not a PEM certificate"))} {
		invalid := base
		invalid.CABundle = bundle
		if _, err := pool.get(invalid, nil); err == nil {
			t.Fatalf("accepted invalid CA bundle %q", bundle)
		}
	}
}
