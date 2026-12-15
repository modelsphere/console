package stack

import (
	"bytes"
	"context"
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

func TestLoadDefaultBOMAndDefaultStack(t *testing.T) {
	bom, err := LoadDefaultBOM()
	if err != nil {
		t.Fatalf("LoadDefaultBOM() error = %v", err)
	}
	if bom.DefaultNamespace != DefaultNamespace {
		t.Fatalf("DefaultNamespace = %q, want %q", bom.DefaultNamespace, DefaultNamespace)
	}
	plan, err := ResolvePlan(bom, PlanOptions{})
	if err != nil {
		t.Fatalf("ResolvePlan() error = %v", err)
	}
	if len(plan.Steps) == 0 {
		t.Fatal("default stack produced 0 steps")
	}
	if plan.SeedImage == "" {
		t.Fatal("expected default no-mirror plan to populate global seedImage for built-in ChartMuseum")
	}
	cmVals, _ := plan.Steps[0].Values["chartmuseum"].(map[string]any)
	if cmVals["seedImage"] != plan.SeedImage {
		t.Fatalf("console chartmuseum.seedImage = %v, want %q", cmVals["seedImage"], plan.SeedImage)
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
	cnPlan, err := ResolvePlan(bom, PlanOptions{Mirror: "cn"})
	if err != nil {
		t.Fatalf("cn mirror error = %v", err)
	}
	if !strings.HasPrefix(cnPlan.Steps[0].ChartRef, "oci://swr.cn-east-3.myhuaweicloud.com/risecloud/") {
		t.Fatalf("expected CN OCI mirror, got %s", cnPlan.Steps[0].ChartRef)
	}
	if cnPlan.Registry != "swr.cn-east-3.myhuaweicloud.com/risecloud" {
		t.Fatalf("unexpected CN registry: %s", cnPlan.Registry)
	}

	// Offline bundle resolves local .tgz files.
	bundle := t.TempDir()
	chartsDir := filepath.Join(bundle, "charts")
	if err := os.MkdirAll(chartsDir, 0755); err != nil {
		t.Fatal(err)
	}
	for _, f := range []string{
		"console-0.3.0.tgz",
		"swiss-0.7.5.tgz",
		"openresty-0.1.28.tgz",
		"autoconfig-0.5.1.tgz",
		"llmscaleoperator-0.5.1.tgz",
		"llm-slo-decision-gen-0.4.0.tgz",
		"model-store-0.2.1.tgz",
		"console-inference-fleets-0.2.0.tgz",
	} {
		if err := os.WriteFile(filepath.Join(chartsDir, f), []byte("tgz"), 0644); err != nil {
			t.Fatal(err)
		}
	}
	offPlan, err := ResolvePlan(bom, PlanOptions{OfflineDir: bundle, Registry: "harbor.local/ms"})
	if err != nil {
		t.Fatalf("offline plan error = %v", err)
	}
	if !strings.HasSuffix(offPlan.Steps[0].ChartRef, "console-0.3.0.tgz") || offPlan.Steps[0].Repository != "" {
		t.Fatalf("unexpected offline chart ref: repo=%q ref=%q", offPlan.Steps[0].Repository, offPlan.Steps[0].ChartRef)
	}

	// Unified ChartMuseum HTTP repository overrides all upstream sources.
	cmPlan, err := ResolvePlan(bom, PlanOptions{ChartRepo: "http://console-chartmuseum.modelsphere-system.svc:8080/"})
	if err != nil {
		t.Fatalf("chartmuseum plan error = %v", err)
	}
	for _, s := range cmPlan.Steps {
		if s.Repository != "http://console-chartmuseum.modelsphere-system.svc:8080" || s.ChartRef != s.Component.Chart {
			t.Fatalf("expected unified ChartMuseum repo for %s, got repo=%q ref=%q", s.Component.Name, s.Repository, s.ChartRef)
		}
	}
}

func TestExportGitOpsWritesPluginCRsWithoutFrontendSpec(t *testing.T) {
	bom, err := LoadDefaultBOM()
	if err != nil {
		t.Fatal(err)
	}
	plan, err := ResolvePlan(bom, PlanOptions{})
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
