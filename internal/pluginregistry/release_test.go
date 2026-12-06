package pluginregistry

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/modelsphere/console/internal/iam"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func testReverseProxy(path string) Route {
	return Route{
		ObjectMeta: metav1.ObjectMeta{Name: "example", Namespace: "console-system"},
		Spec: iam.ReverseProxySpec{
			Matcher:    iam.ReverseProxyMatcher{Path: path},
			Upstream:   iam.ReverseProxyUpstream{Scheme: "http", Host: "example.console-system.svc", Port: 8080},
			Directives: iam.ReverseProxyDirectives{AuthProxy: true},
		},
	}
}

func TestValidateReverseProxyRejectsConsoleOwnedPrefixes(t *testing.T) {
	for _, p := range []string{
		"/api/*", "/api/iam/*", "/api/me/*", "/api/router/*", "/api/capabilities/*",
		"/oapis/console.modelsphere.dev/*",
		"/oapis/iam.theriseunion.io/*",
		"/oapis/router.modelsphere.dev/*",
		"/oapis/resources.modelsphere.dev/*",
		"/oauth/*", "/v1/*", "/plugins/*",
	} {
		t.Run(p, func(t *testing.T) {
			err := ValidateReverseProxy(testReverseProxy(p))
			if err == nil || !strings.Contains(err.Error(), "reserved") {
				t.Fatalf("ValidateReverseProxy(%q) error = %v, want reserved-prefix error", p, err)
			}
		})
	}
}

func TestValidateReverseProxyAcceptsFullDirectives(t *testing.T) {
	route := testReverseProxy("/oapis/dashboard.example.io/v1alpha1/*")
	route.Spec.Directives = iam.ReverseProxyDirectives{
		AuthProxy:       true,
		WrapTransport:   true,
		Method:          "GET",
		StripPathPrefix: "/oapis/dashboard.example.io/v1alpha1",
		StripPathSuffix: "/raw",
		HeaderUp:        []string{"+X-Custom foo", "-X-Drop*"},
		HeaderDown:      []string{"X-Powered-By modelsphere"},
		Rewrite:         []iam.ReverseProxyRewriteRule{{From: "^/old/(.*)$", To: "/new/$1"}},
		Replace:         []iam.ReverseProxyReplaceRule{{From: "foo", To: "bar"}},
	}
	route.Spec.Upstream.Scheme = "https"
	route.Spec.Upstream.InsecureSkipVerify = true
	route.Spec.Upstream.CABundle = base64.StdEncoding.EncodeToString([]byte("dummy-pem"))

	if err := ValidateReverseProxy(route); err != nil {
		t.Fatalf("ValidateReverseProxy() rejected valid directives: %v", err)
	}
}

func TestValidateReverseProxyRejectsUnsafeConfigurations(t *testing.T) {
	cases := []struct {
		name   string
		mutate func(*Route)
	}{
		{"skipAuth and authProxy", func(r *Route) {
			r.Spec.Directives.SkipAuthentication = true
			r.Spec.Directives.AuthProxy = true
		}},
		{"invalid rewrite regex", func(r *Route) {
			r.Spec.Directives.Rewrite = []iam.ReverseProxyRewriteRule{{From: "[unclosed", To: "x"}}
		}},
		{"invalid replace regex", func(r *Route) {
			r.Spec.Directives.Replace = []iam.ReverseProxyReplaceRule{{From: "[unclosed", To: "x"}}
		}},
		{"invalid caBundle base64", func(r *Route) {
			r.Spec.Upstream.CABundle = "not valid base64!!!"
		}},
		{"path traversal in matcher", func(r *Route) {
			r.Spec.Matcher.Path = "/oapis/example.io/../secret/*"
		}},
		{"root matcher", func(r *Route) {
			r.Spec.Matcher.Path = "/*"
		}},
		{"wildcard overlapping /api", func(r *Route) {
			r.Spec.Matcher.Path = "/a*"
		}},
		{"wildcard overlapping /oauth and /oapis", func(r *Route) {
			r.Spec.Matcher.Path = "/o*"
		}},
		{"wildcard overlapping all /oapis", func(r *Route) {
			r.Spec.Matcher.Path = "/oapis/*"
		}},
		{"wildcard overlapping /v1", func(r *Route) {
			r.Spec.Matcher.Path = "/v*"
		}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			route := testReverseProxy("/oapis/example.io/v1/dashboard/*")
			tc.mutate(&route)
			if err := ValidateReverseProxy(route); err == nil {
				t.Fatalf("expected error for %s", tc.name)
			}
		})
	}
}

func TestParsePluginMetaToleratesUnknownFieldsAndValidatesContract(t *testing.T) {
	raw := []byte(`
apiVersion: v1
group: example.io
name: k8s-dashboard
version: 0.5.89
displayName: Cluster Management
imageContract: v1
categories:
  - cluster
agent:
  chart:
    name: k8s-dashboard-agent
unknownFutureField:
  nested: true
frontend:
  type: component
  runtime: remote
  entry: index.umd.js
uninstallPrecheck:
  path: /oapis/k8s-dashboard.example.io/v1alpha1/uninstall-precheck
  timeoutSeconds: 10
roleTemplates:
  - name: viewer
    uiPermissions:
      - k8s-dashboard.example.io/cluster.view
`)
	meta, err := ParsePluginMeta(raw)
	if err != nil {
		t.Fatalf("ParsePluginMeta() rejected valid plugin.yaml: %v", err)
	}
	if meta.Name != "k8s-dashboard" || meta.Group != "example.io" || meta.Version != "0.5.89" || meta.ImageContract != "v1" {
		t.Fatalf("unexpected meta: %+v", meta)
	}

	// Non-strict semver should still fail.
	if _, err := ParsePluginMeta([]byte("apiVersion: v1\ngroup: modelsphere.dev\nname: demo\nversion: v1.0.0\n")); err == nil {
		t.Fatal("expected strict SemVer error")
	}
	// Bad uninstallPrecheck path should fail.
	if _, err := ParsePluginMeta([]byte("apiVersion: v1\ngroup: modelsphere.dev\nname: demo\nversion: 1.0.0\nuninstallPrecheck:\n  path: /api/v1/pods\n")); err == nil {
		t.Fatal("expected uninstallPrecheck /oapis/ error")
	}
	// Bad UI permission group should fail.
	if _, err := ParsePluginMeta([]byte("apiVersion: v1\ngroup: modelsphere.dev\nname: demo\nversion: 1.0.0\nroleTemplates:\n  - name: r\n    uiPermissions: [other.modelsphere.dev/a.view]\n")); err == nil {
		t.Fatal("expected UI permission group mismatch error")
	}
}
