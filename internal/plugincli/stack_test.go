package plugincli

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStackInstallDryRunAndExportGitOpsCommands(t *testing.T) {
	t.Run("install --dry-run prints full open-source stack plan", func(t *testing.T) {
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"install", "--mirror", "cn", "--dry-run"})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		text := out.String()
		for _, want := range []string{"modelsphere-system", "console", "swiss", "openresty", "autoconfig", "llmscaleoperator", "model-store", "inference-fleets", "modelsphere.dev--swiss"} {
			if !strings.Contains(text, want) {
				t.Fatalf("dry-run output missing %q:\n%s", want, text)
			}
		}
	})

	t.Run("CNZONE=cn enables CN mirror without flags", func(t *testing.T) {
		t.Setenv("CNZONE", "cn")
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"install", "--dry-run"})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		text := out.String()
		if !strings.Contains(text, "swr.cn-east-3.myhuaweicloud.com/risecloud") {
			t.Fatalf("expected CNZONE=cn to select CN registry:\n%s", text)
		}
	})

	t.Run("export-gitops writes declarative Plugin CRs", func(t *testing.T) {
		outDir := filepath.Join(t.TempDir(), "gitops")
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"export-gitops", "-o", outDir})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		if _, err := os.Stat(filepath.Join(outDir, "stack-plan.yaml")); err != nil {
			t.Fatalf("missing stack-plan.yaml: %v", err)
		}
		if _, err := os.Stat(filepath.Join(outDir, "plugins", "modelsphere.dev--swiss.yaml")); err != nil {
			t.Fatalf("missing swiss Plugin CR: %v", err)
		}
	})

	t.Run("service-proxy mode sends token cookie without overwriting Authorization", func(t *testing.T) {
		proxyClient := &consoleClient{token: "console-jwt", viaServiceProxy: true}
		req := httptest.NewRequest(http.MethodGet, "https://k8s.example/api/v1/namespaces/modelsphere-system/services/http:console-console:8080/proxy/oapis/console.modelsphere.dev/v1alpha1/stack/status", nil)
		proxyClient.applyAuth(req)
		if got := req.Header.Get("Authorization"); got != "" {
			t.Fatalf("service-proxy request must leave Authorization empty for kubeconfig auth, got %q", got)
		}
		cookie, err := req.Cookie("token")
		if err != nil || cookie.Value != "console-jwt" {
			t.Fatalf("expected token cookie on service-proxy request, got %v (%v)", cookie, err)
		}

		directClient := &consoleClient{token: "console-jwt", viaServiceProxy: false}
		directReq := httptest.NewRequest(http.MethodGet, "http://10.0.0.1:30370/oapis/console.modelsphere.dev/v1alpha1/stack/status", nil)
		directClient.applyAuth(directReq)
		if got := directReq.Header.Get("Authorization"); got != "Bearer console-jwt" {
			t.Fatalf("direct request Authorization = %q, want Bearer console-jwt", got)
		}
	})
}
