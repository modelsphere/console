package stack

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	storagev1 "k8s.io/api/storage/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/version"
	fakediscovery "k8s.io/client-go/discovery/fake"
	k8sfake "k8s.io/client-go/kubernetes/fake"
)

func sampleDefaultVersions() map[string]string {
	return map[string]string{
		"console":                "0.3.0",
		"swiss":                  "0.7.4",
		"openresty":              "0.1.28",
		"autoconfig":             "0.5.1",
		"llmOperator":            "0.5.1",
		"llmslo":                 "0.3.1",
		"modelStore":             "0.3.0",
		"consoleInferenceFleets": "0.3.0",
		"canary":                 "0.4.2",
	}
}

func TestLoadDefaultBOMHasNoHardcodedComponentVersions(t *testing.T) {
	bom, err := LoadDefaultBOM()
	if err != nil {
		t.Fatalf("LoadDefaultBOM() error = %v", err)
	}
	if bom.DefaultNamespace != DefaultNamespace {
		t.Fatalf("DefaultNamespace = %q, want %q", bom.DefaultNamespace, DefaultNamespace)
	}
	for _, comp := range bom.Components {
		if comp.Version != "" {
			t.Fatalf("embedded default-bom.yaml must not hardcode component %s version %q", comp.Name, comp.Version)
		}
		for _, m := range comp.ImageMappings {
			if strings.Contains(m.Tag, "-dev.") || strings.Contains(m.Tag, "-latest") {
				t.Fatalf("component %s imageMapping %s must not embed dev/latest tag %q", comp.Name, m.Image, m.Tag)
			}
		}
	}

	// Resolving without any external version source must fail explicitly (no binary fallback).
	if _, err := ResolvePlan(bom, PlanOptions{}); err == nil || !strings.Contains(err.Error(), "has no version") {
		t.Fatalf("expected missing version error without external source, got %v", err)
	}

	// Resolving with external versions (modelsphere environments/default.yaml) succeeds.
	plan, err := ResolvePlan(bom, PlanOptions{Versions: sampleDefaultVersions()})
	if err != nil {
		t.Fatalf("ResolvePlan() error = %v", err)
	}
	if len(plan.Steps) == 0 {
		t.Fatal("default stack produced 0 steps")
	}
	smVals, _ := plan.Steps[0].Values["stackManager"].(map[string]any)
	if enabled, _ := smVals["enabled"].(bool); !enabled {
		t.Fatalf("modelsphere install must enable stackManager.enabled=true on L1 console, got %v", smVals)
	}
	// console must always precede swiss and downstream plugins
	pos := map[string]int{}
	for i, s := range plan.Steps {
		pos[s.Component.Name] = i
	}
	if pos["console"] > pos["swiss"] {
		t.Fatalf("console (%d) must come before swiss (%d)", pos["console"], pos["swiss"])
	}
	if pos["swiss"] > pos["inference-fleets"] {
		t.Fatalf("swiss (%d) must come before inference-fleets (%d)", pos["swiss"], pos["inference-fleets"])
	}
	if pos["openresty"] > pos["autoconfig"] {
		t.Fatalf("openresty (%d) must come before autoconfig (%d)", pos["openresty"], pos["autoconfig"])
	}
	if pos["llmscaleoperator"] > pos["llm-slo"] {
		t.Fatalf("llmscaleoperator (%d) must come before llm-slo (%d)", pos["llmscaleoperator"], pos["llm-slo"])
	}
}

func TestResolvePlanTransitiveDepsAndDisablingRequiredDepFails(t *testing.T) {
	bom, err := LoadDefaultBOM()
	if err != nil {
		t.Fatal(err)
	}
	enableTrue := true
	enableFalse := false
	// Enable canary on default stack: swiss is already included, succeeds.
	plan, err := ResolvePlan(bom, PlanOptions{
		Versions: sampleDefaultVersions(),
		Site: &SiteConfig{Spec: SiteSpec{
			Extensions: map[string]ExtensionOverride{
				"canary": {Enabled: &enableTrue},
			},
		}},
	})
	if err != nil {
		t.Fatalf("ResolvePlan() error = %v", err)
	}
	names := make([]string, len(plan.Steps))
	for i, s := range plan.Steps {
		names[i] = s.Component.Name
	}
	if !strings.Contains(strings.Join(names, ","), "canary") {
		t.Fatalf("expected canary in plan, got %v", names)
	}

	// Disabling swiss while inference-fleets is enabled must fail cleanly.
	_, err = ResolvePlan(bom, PlanOptions{
		Versions: sampleDefaultVersions(),
		Site: &SiteConfig{Spec: SiteSpec{
			Extensions: map[string]ExtensionOverride{
				"swiss": {Enabled: &enableFalse},
			},
		}},
	})
	if err == nil || !strings.Contains(err.Error(), "requires \"swiss\"") {
		t.Fatalf("expected missing required dependency error, got %v", err)
	}
}

func TestResolvePlanMirrorAndOfflineBundle(t *testing.T) {
	bom, err := LoadDefaultBOM()
	if err != nil {
		t.Fatal(err)
	}
	cnPlan, err := ResolvePlan(bom, PlanOptions{Mirror: "cn", Versions: sampleDefaultVersions()})
	if err != nil {
		t.Fatalf("cn mirror error = %v", err)
	}
	if cnPlan.Steps[0].Repository != "https://modelsphere.github.io/helm-charts" {
		t.Fatalf("expected unified helm-charts repo for console, got %s", cnPlan.Steps[0].Repository)
	}
	if cnPlan.Registry != "modelsphere.tencentcloudcr.com/4pdosc" {
		t.Fatalf("unexpected CN registry: %s", cnPlan.Registry)
	}
	if img, ok := cnPlan.Steps[0].Values["image"].(map[string]any); !ok || img["repository"] != "modelsphere.tencentcloudcr.com/4pdosc/console" {
		t.Fatalf("expected console image rewritten to TCR mirror, got %#v", cnPlan.Steps[0].Values["image"])
	}
	if cm, ok := cnPlan.Steps[0].Values["chartmuseum"].(map[string]any); ok {
		if _, hasImg := cm["image"]; hasImg {
			t.Fatalf("third-party chartmuseum image must not be rewritten into 4pdosc mirror: %#v", cm["image"])
		}
		if _, hasAuth := cm["auth"]; hasAuth {
			t.Fatalf("online install must not enable anonymousGet on built-in ChartMuseum: %#v", cm["auth"])
		}
	}

	// Offline bundle resolves local .tgz files via auto-discovered versions.
	bundle := t.TempDir()
	chartsDir := filepath.Join(bundle, "charts")
	if err := os.MkdirAll(chartsDir, 0755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{
		"console-0.3.1.tgz",
		"swiss-0.7.4.tgz",
		"openresty-0.1.28.tgz",
		"autoconfig-0.5.1.tgz",
		"llmscaleoperator-0.5.1.tgz",
		"llm-slo-decision-gen-0.3.1.tgz",
		"model-store-0.3.0.tgz",
		"console-inference-fleets-0.3.0.tgz",
	} {
		if err := os.WriteFile(filepath.Join(chartsDir, f), []byte("tgz"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	discovered, err := DiscoverOfflineVersions(bundle)
	if err != nil {
		t.Fatalf("DiscoverOfflineVersions error = %v", err)
	}
	offPlan, err := ResolvePlan(bom, PlanOptions{OfflineDir: bundle, Registry: "harbor.local/ms", ChartVersions: discovered})
	if err != nil {
		t.Fatalf("offline plan error = %v", err)
	}
	if !strings.HasSuffix(offPlan.Steps[0].ChartRef, "console-0.3.1.tgz") || offPlan.Steps[0].Repository != "" {
		t.Fatalf("unexpected offline chart ref: repo=%q ref=%q", offPlan.Steps[0].Repository, offPlan.Steps[0].ChartRef)
	}
	if cm, ok := offPlan.Steps[0].Values["chartmuseum"].(map[string]any); !ok {
		t.Fatalf("offline plan missing console chartmuseum values: %#v", offPlan.Steps[0].Values)
	} else if auth, ok := cm["auth"].(map[string]any); !ok || auth["anonymousGet"] != true {
		t.Fatalf("offline bundle install without external chartRepo must set chartmuseum.auth.anonymousGet=true, got %#v", cm)
	}
	offExtPlan, err := ResolvePlan(bom, PlanOptions{OfflineDir: bundle, ChartRepo: "https://ext.example/charts", ChartVersions: discovered})
	if err != nil {
		t.Fatalf("offline+external chartRepo plan error = %v", err)
	}
	if cm, ok := offExtPlan.Steps[0].Values["chartmuseum"].(map[string]any); ok {
		if _, hasAuth := cm["auth"]; hasAuth {
			t.Fatalf("offline bundle with external chartRepo must not enable anonymousGet on built-in ChartMuseum: %#v", cm["auth"])
		}
	}

	// Unified ChartMuseum HTTP repository overrides all upstream sources.
	cmPlan, err := ResolvePlan(bom, PlanOptions{
		ChartRepo:     "http://console-chartmuseum.modelsphere-system.svc:8080/",
		ChartVersions: discovered,
	})
	if err != nil {
		t.Fatalf("chartmuseum plan error = %v", err)
	}
	for _, s := range cmPlan.Steps {
		if s.Repository != "http://console-chartmuseum.modelsphere-system.svc:8080" || s.ChartRef != s.Component.Chart {
			t.Fatalf("expected unified ChartMuseum repo for %s, got repo=%q ref=%q", s.Component.Name, s.Repository, s.ChartRef)
		}
	}

	// Explicit BOM pins must take precedence over newer versions discovered in ChartVersions.
	customBOM := *bom
	customBOM.Components = append([]Component(nil), bom.Components...)
	for i := range customBOM.Components {
		if customBOM.Components[i].Name == "console" {
			customBOM.Components[i].Version = "0.2.9"
		}
		if customBOM.Components[i].Name == "swiss" {
			customBOM.Components[i].Version = "0.7.1"
		}
	}
	pinnedPlan, err := ResolvePlan(&customBOM, PlanOptions{
		ChartRepo:     "http://console-chartmuseum.modelsphere-system.svc:8080",
		ChartVersions: discovered,
	})
	if err != nil {
		t.Fatalf("pinned BOM plan error = %v", err)
	}
	for _, s := range pinnedPlan.Steps {
		if s.Component.Name == "console" && s.Version != "0.2.9" {
			t.Fatalf("explicit BOM console version = %q, want 0.2.9 over discovered 0.3.1", s.Version)
		}
		if s.Component.Name == "swiss" && s.Version != "0.7.1" {
			t.Fatalf("explicit BOM swiss version = %q, want 0.7.1 over discovered 0.7.4", s.Version)
		}
		if s.Component.Name == "model-store" && s.Version != "0.3.0" {
			t.Fatalf("unpinned BOM model-store version = %q, want discovered 0.3.0", s.Version)
		}
	}
}

func TestExportGitOpsWritesPluginCRsWithoutFrontendSpec(t *testing.T) {
	bom, err := LoadDefaultBOM()
	if err != nil {
		t.Fatal(err)
	}
	plan, err := ResolvePlan(bom, PlanOptions{Versions: sampleDefaultVersions()})
	if err != nil {
		t.Fatal(err)
	}
	outDir := t.TempDir()
	files, err := ExportGitOps(plan, outDir)
	if err != nil {
		t.Fatalf("ExportGitOps() error = %v", err)
	}
	// 1 summary + 3 Console Plugin CRs in standard profile (swiss, model-files, inference-fleets)
	if len(files) != 4 {
		t.Fatalf("written files = %d (%v), want 4", len(files), files)
	}
	swissYAML, err := os.ReadFile(filepath.Join(outDir, "plugins", "modelsphere.dev--swiss.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(swissYAML)
	if !strings.Contains(text, "kind: Plugin") || strings.Contains(text, "frontend") {
		t.Fatalf("Plugin CR should be pure spec without frontend fields:\n%s", text)
	}
}

func TestRunPreflight(t *testing.T) {
	client := k8sfake.NewSimpleClientset(
		&corev1.Node{
			ObjectMeta: metav1.ObjectMeta{Name: "gpu-01"},
			Status: corev1.NodeStatus{
				Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: corev1.ConditionTrue}},
				Allocatable: corev1.ResourceList{
					corev1.ResourceName("nvidia.com/gpu"): resource.MustParse("8"),
				},
			},
		},
		&storagev1.StorageClass{
			ObjectMeta: metav1.ObjectMeta{
				Name:        "ceph-block",
				Annotations: map[string]string{"storageclass.kubernetes.io/is-default-class": "true"},
			},
		},
	)
	client.Discovery().(*fakediscovery.FakeDiscovery).FakedServerVersion = &version.Info{GitVersion: "v1.31.2"}

	report, err := RunPreflight(context.Background(), client, "v3.16.3")
	if err != nil {
		t.Fatalf("RunPreflight() error = %v", err)
	}
	if report.HasFailures() {
		t.Fatalf("expected no preflight failures, got %+v", report.Checks)
	}
	if report.DefaultStorageClass != "ceph-block" || report.GPUNodes != 1 || report.TotalGPUs != 8 {
		t.Fatalf("unexpected preflight summary: %+v", report)
	}
	var buf bytes.Buffer
	if err := report.WriteTable(&buf); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(buf.String(), "ceph-block") || !strings.Contains(buf.String(), "8 accelerator(s)") {
		t.Fatalf("unexpected preflight table:\n%s", buf.String())
	}
}

func TestVersionsYAMLAndChartMuseumOrIndexDiscoveryPrecedence(t *testing.T) {
	bom, err := LoadDefaultBOM()
	if err != nil {
		t.Fatal(err)
	}

	// Parse a modelsphere environments/default.yaml style file.
	versions, err := ParseVersionsYAML([]byte(`
registry: 4pdosc
versions:
  console: "0.3.2"
  swiss: "0.7.4"
  modelStore: "0.3.1"
  consoleInferenceFleets: "0.3.2"
`))
	if err != nil {
		t.Fatalf("ParseVersionsYAML error = %v", err)
	}

	// Simulate ChartMuseum /api/charts returning multiple versions including prereleases.
	cmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/charts" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte(`{
			"console": [{"version":"0.3.0"}],
			"swiss": [{"version":"0.7.4"}],
			"openresty": [{"version":"0.1.28"}],
			"autoconfig": [{"version":"0.5.2"}],
			"llmscaleoperator": [{"version":"0.5.1"}],
			"llm-slo-decision-gen": [{"version":"0.3.1"}],
			"model-store": [{"version":"0.3.0"},{"version":"0.3.5-rc1"},{"version":"0.3.4"}],
			"console-inference-fleets": [{"version":"0.3.3"}]
		}`))
	}))
	defer cmSrv.Close()

	cmVersions, err := FetchRepoChartVersions(context.Background(), cmSrv.URL, cmSrv.Client())
	if err != nil {
		t.Fatalf("FetchRepoChartVersions(ChartMuseum) error = %v", err)
	}
	if cmVersions["model-store"] != "0.3.4" {
		t.Fatalf("expected highest stable model-store 0.3.4, got %q", cmVersions["model-store"])
	}

	// Also verify fallback to standard Helm repo index.yaml when /api/charts returns 404.
	idxSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/index.yaml" {
			http.NotFound(w, r)
			return
		}
		_, _ = w.Write([]byte("apiVersion: v1\nentries:\n  autoconfig:\n    - version: 0.5.2\n    - version: 0.5.3-rc1\n"))
	}))
	defer idxSrv.Close()

	idxVersions, err := FetchRepoChartVersions(context.Background(), idxSrv.URL, idxSrv.Client())
	if err != nil {
		t.Fatalf("FetchRepoChartVersions(index.yaml) error = %v", err)
	}
	if idxVersions["autoconfig"] != "0.5.2" {
		t.Fatalf("index.yaml autoconfig = %q, want 0.5.2", idxVersions["autoconfig"])
	}

	plan, err := ResolvePlan(bom, PlanOptions{
		Versions:      versions,
		ChartVersions: cmVersions,
		Site: &SiteConfig{Spec: SiteSpec{
			Extensions: map[string]ExtensionOverride{
				"inference-fleets": {Version: "0.3.9"},
			},
		}},
	})
	if err != nil {
		t.Fatalf("ResolvePlan error = %v", err)
	}
	got := map[string]string{}
	for _, s := range plan.Steps {
		got[s.Component.Name] = s.Version
	}
	// Precedence: site.yaml > --versions (default.yaml) > ChartMuseum
	if got["inference-fleets"] != "0.3.9" {
		t.Fatalf("inference-fleets version = %q, want site override 0.3.9", got["inference-fleets"])
	}
	if got["model-store"] != "0.3.1" {
		t.Fatalf("model-store version = %q, want --versions override 0.3.1", got["model-store"])
	}
	if got["autoconfig"] != "0.5.2" {
		t.Fatalf("autoconfig version = %q, want ChartMuseum discovered 0.5.2", got["autoconfig"])
	}
	if got["openresty"] != "0.1.28" {
		t.Fatalf("openresty version = %q, want ChartMuseum discovered 0.1.28", got["openresty"])
	}
}
