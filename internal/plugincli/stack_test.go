package plugincli

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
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

	t.Run("install --versions applies modelsphere environments/default.yaml versions", func(t *testing.T) {
		versionsFile := filepath.Join(t.TempDir(), "default.yaml")
		if err := os.WriteFile(versionsFile, []byte("versions:\n  console: \"0.3.1\"\n  modelStore: \"0.3.2\"\n  consoleInferenceFleets: \"0.3.3\"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"install", "--versions", versionsFile, "--dry-run"})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		text := out.String()
		for _, want := range []string{"0.3.1", "0.3.2", "0.3.3"} {
			if !strings.Contains(text, want) {
				t.Fatalf("dry-run output missing overridden version %q:\n%s", want, text)
			}
		}
	})

	t.Run("plugin install shorthand resolution and isolated repo pull", func(t *testing.T) {
		if chart, key := resolvePluginShorthand("model-files"); chart != "model-store" || key != "modelStore" {
			t.Fatalf("resolvePluginShorthand(model-files) = (%q, %q)", chart, key)
		}
		if chart, key := resolvePluginShorthand("inference-fleets"); chart != "console-inference-fleets" || key != "consoleInferenceFleets" {
			t.Fatalf("resolvePluginShorthand(inference-fleets) = (%q, %q)", chart, key)
		}
		if !isBarePluginName("model-store") || !isBarePluginName("inference-fleets") {
			t.Fatal("expected bare plugin names to be detected")
		}
		if isBarePluginName("oci://ghcr.io/modelsphere/charts/model-store") || isBarePluginName("./model-store-0.3.0.tgz") {
			t.Fatal("expected oci:// and local paths not to be treated as bare plugin names")
		}

		// Verify PullRepoChart runs from an isolated directory and returns the pulled .tgz.
		dest := t.TempDir()
		fakeHelm := filepath.Join(t.TempDir(), "helm")
		script := `#!/bin/sh
set -eu
dest=""
chart=""
while [ $# -gt 0 ]; do
  case "$1" in
    pull) chart="$2"; shift 2 ;;
    --destination) dest="$2"; shift 2 ;;
    *) shift ;;
  esac
done
touch "$dest/${chart}-0.3.0.tgz"
`
		if err := os.WriteFile(fakeHelm, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		runner := Runner{HelmPath: fakeHelm, CommandTimeout: 10 * time.Second}
		pulled, err := runner.PullRepoChart(context.Background(), "https://modelsphere.github.io/helm-charts", "model-store", "0.3.0", dest)
		if err != nil {
			t.Fatalf("PullRepoChart error = %v", err)
		}
		if filepath.Base(pulled) != "model-store-0.3.0.tgz" {
			t.Fatalf("pulled = %q, want model-store-0.3.0.tgz", pulled)
		}
	})
}
