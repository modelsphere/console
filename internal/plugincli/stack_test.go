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

	"github.com/modelsphere/console/internal/stack"
)

func writeSampleDefaultVersionsFile(t *testing.T) string {
	t.Helper()
	p := filepath.Join(t.TempDir(), "default.yaml")
	body := `versions:
  console: "0.3.1"
  swiss: "0.7.4"
  openresty: "0.1.28"
  autoconfig: "0.5.1"
  llmOperator: "0.5.1"
  llmslo: "0.3.1"
  modelStore: "0.3.2"
  consoleInferenceFleets: "0.3.3"
`
	if err := os.WriteFile(p, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func TestStackInstallDryRunAndExportGitOpsCommands(t *testing.T) {
	t.Run("install --dry-run without any version source fails explicitly", func(t *testing.T) {
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"install", "--dry-run"})
		err := cmd.Execute()
		if err == nil || !strings.Contains(err.Error(), "has no version") {
			t.Fatalf("expected missing version error when no external source is given, got err=%v\noutput:\n%s", err, out.String())
		}
	})

	t.Run("install --versions --dry-run prints full open-source stack plan", func(t *testing.T) {
		versionsFile := writeSampleDefaultVersionsFile(t)
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"install", "--mirror", "cn", "--versions", versionsFile, "--dry-run"})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		text := out.String()
		for _, want := range []string{"modelsphere-system", "console", "0.3.1", "swiss", "0.7.4", "openresty", "autoconfig", "llmscaleoperator", "model-store", "0.3.2", "inference-fleets", "0.3.3", "modelsphere.dev--swiss"} {
			if !strings.Contains(text, want) {
				t.Fatalf("dry-run output missing %q:\n%s", want, text)
			}
		}
	})

	t.Run("CNZONE=cn with --chart-repo resolves versions from ChartMuseum", func(t *testing.T) {
		t.Setenv("CNZONE", "cn")
		cmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.URL.Path != "/api/charts" {
				http.NotFound(w, r)
				return
			}
			_, _ = w.Write([]byte(`{
				"console": [{"version":"0.3.1"}],
				"swiss": [{"version":"0.7.4"}],
				"openresty": [{"version":"0.1.28"}],
				"autoconfig": [{"version":"0.5.2"}],
				"llmscaleoperator": [{"version":"0.5.1"}],
				"llm-slo-decision-gen": [{"version":"0.3.1"}],
				"model-store": [{"version":"0.3.0"}],
				"console-inference-fleets": [{"version":"0.3.0"}]
			}`))
		}))
		defer cmSrv.Close()

		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"install", "--chart-repo", cmSrv.URL, "--dry-run"})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		text := out.String()
		if !strings.Contains(text, "swr.cn-east-3.myhuaweicloud.com/risecloud") || !strings.Contains(text, "0.5.2") {
			t.Fatalf("expected CNZONE=cn registry and ChartMuseum version 0.5.2:\n%s", text)
		}

		// Also verify spec.chartRepo from -f site.yaml triggers discovery without --chart-repo flag.
		siteFile := filepath.Join(t.TempDir(), "site.yaml")
		if err := os.WriteFile(siteFile, []byte("spec:\n  chartRepo: "+cmSrv.URL+"\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		var siteOut bytes.Buffer
		siteCmd := New()
		siteCmd.SetOut(&siteOut)
		siteCmd.SetErr(&siteOut)
		siteCmd.SetArgs([]string{"install", "-f", siteFile, "--dry-run"})
		if err := siteCmd.Execute(); err != nil {
			t.Fatalf("install -f site.yaml error = %v\noutput:\n%s", err, siteOut.String())
		}
		if !strings.Contains(siteOut.String(), "0.5.2") {
			t.Fatalf("expected site.yaml chartRepo discovery to resolve 0.5.2:\n%s", siteOut.String())
		}
	})

	t.Run("export-gitops writes declarative Plugin CRs", func(t *testing.T) {
		versionsFile := writeSampleDefaultVersionsFile(t)
		outDir := filepath.Join(t.TempDir(), "gitops")
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"export-gitops", "--versions", versionsFile, "-o", outDir})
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

	t.Run("bootstrapConsoleL1 honors Console version override instead of embedded chart", func(t *testing.T) {
		argsLog := filepath.Join(t.TempDir(), "helm-args.txt")
		fakeHelm := filepath.Join(t.TempDir(), "helm")
		script := "#!/bin/sh\nprintf '%s\\n' \"$@\" > " + argsLog + "\n"
		if err := os.WriteFile(fakeHelm, []byte(script), 0o755); err != nil {
			t.Fatal(err)
		}
		runner := Runner{HelmPath: fakeHelm, CommandTimeout: 10 * time.Second}
		plan := &stack.InstallPlan{
			Namespace: "modelsphere-system",
			Steps: []stack.InstallStep{{
				Component:   stack.Component{Name: "console", Chart: "console"},
				ReleaseName: "console",
				Namespace:   "modelsphere-system",
				ChartRef:    "console",
				Repository:  "https://modelsphere.github.io/helm-charts",
				Version:     "0.9.9",
			}},
		}
		var out bytes.Buffer
		if err := bootstrapConsoleL1(context.Background(), &out, runner, &Options{Timeout: 10 * time.Second}, plan); err != nil {
			t.Fatalf("bootstrapConsoleL1 error = %v", err)
		}
		logged, err := os.ReadFile(argsLog)
		if err != nil {
			t.Fatal(err)
		}
		text := string(logged)
		if !strings.Contains(text, "--version\n0.9.9") || !strings.Contains(text, "--repo\nhttps://modelsphere.github.io/helm-charts") {
			t.Fatalf("expected bootstrapConsoleL1 to honor overridden Console version 0.9.9, got args:\n%s", text)
		}
	})

	t.Run("plugin install shorthand resolution and relative --helm path in isolated PullRepoChart", func(t *testing.T) {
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

		// Verify PullRepoChart works with a relative --helm executable path (./bin/helm).
		workspace := t.TempDir()
		binDir := filepath.Join(workspace, "bin")
		if err := os.MkdirAll(binDir, 0o755); err != nil {
			t.Fatal(err)
		}
		fakeHelm := filepath.Join(binDir, "helm")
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
		origWD, err := os.Getwd()
		if err != nil {
			t.Fatal(err)
		}
		if err := os.Chdir(workspace); err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = os.Chdir(origWD) })

		dest := t.TempDir()
		runner := Runner{HelmPath: "./bin/helm", CommandTimeout: 10 * time.Second}
		pulled, err := runner.PullRepoChart(context.Background(), "https://modelsphere.github.io/helm-charts", "model-store", "0.3.0", dest)
		if err != nil {
			t.Fatalf("PullRepoChart with relative ./bin/helm error = %v", err)
		}
		if filepath.Base(pulled) != "model-store-0.3.0.tgz" {
			t.Fatalf("pulled = %q, want model-store-0.3.0.tgz", pulled)
		}
	})

	t.Run("offline L2 upload and resolved versions YAML forwarding", func(t *testing.T) {
		chartsDir := t.TempDir()
		swissTgz := filepath.Join(chartsDir, "swiss-0.7.4.tgz")
		msTgz := filepath.Join(chartsDir, "model-store-0.3.0.tgz")
		if err := os.WriteFile(swissTgz, []byte("swiss-tgz"), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(msTgz, []byte("ms-tgz"), 0o600); err != nil {
			t.Fatal(err)
		}

		var uploaded int
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Method == http.MethodPost && r.URL.Path == "/oapis/console.modelsphere.dev/v1alpha1/plugins/upload" {
				uploaded++
				w.Header().Set("Content-Type", "application/json")
				_, _ = w.Write([]byte(`{"chartMuseumURL":"http://console-chartmuseum.modelsphere-system.svc:8080"}`))
				return
			}
			http.NotFound(w, r)
		}))
		defer srv.Close()

		plan := &stack.InstallPlan{
			OfflineDir: chartsDir,
			Steps: []stack.InstallStep{
				{Component: stack.Component{Name: "console", Chart: "console", VersionsKey: "console"}, Version: "0.3.1", ChartRef: filepath.Join(chartsDir, "console-0.3.1.tgz")},
				{Component: stack.Component{Name: "swiss", Chart: "swiss", VersionsKey: "swiss"}, Version: "0.7.4", ChartRef: swissTgz},
				{Component: stack.Component{Name: "model-store", Chart: "model-store", VersionsKey: "modelStore"}, Version: "0.3.0", ChartRef: msTgz},
			},
		}
		var out bytes.Buffer
		api := &consoleClient{httpClient: srv.Client(), baseURL: srv.URL}
		cmURL, err := uploadOfflineL2Charts(context.Background(), &out, api, plan)
		if err != nil {
			t.Fatalf("uploadOfflineL2Charts error = %v", err)
		}
		if uploaded != 2 || cmURL != "http://console-chartmuseum.modelsphere-system.svc:8080" {
			t.Fatalf("uploaded=%d cmURL=%q", uploaded, cmURL)
		}
		rawYAML, err := marshalPlanVersionsYAML(plan)
		if err != nil {
			t.Fatalf("marshalPlanVersionsYAML error = %v", err)
		}
		parsed, err := stack.ParseVersionsYAML([]byte(rawYAML))
		if err != nil {
			t.Fatalf("ParseVersionsYAML error = %v\n%s", err, rawYAML)
		}
		if parsed["console"] != "0.3.1" || parsed["swiss"] != "0.7.4" || parsed["modelStore"] != "0.3.0" {
			t.Fatalf("unexpected parsed versions: %+v", parsed)
		}
	})
}
