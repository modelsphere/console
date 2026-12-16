package plugincli

import (
	"bytes"
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"gopkg.in/yaml.v3"
)

type renderedDoc struct {
	APIVersion string `yaml:"apiVersion"`
	Kind       string `yaml:"kind"`
	Metadata   struct {
		Name   string            `yaml:"name"`
		Labels map[string]string `yaml:"labels"`
	} `yaml:"metadata"`
	Spec map[string]any `yaml:"spec"`
}

func TestConsoleChartSelectorAndWorkloadInvariants(t *testing.T) {
	helmBin, err := exec.LookPath("helm")
	if err != nil {
		t.Skip("helm binary not found in PATH")
	}

	chartSrc := filepath.Join("..", "..", "helm", "console")
	chartCopy := filepath.Join(t.TempDir(), "console")
	if err := copyDirTree(chartSrc, chartCopy); err != nil {
		t.Fatalf("copy console chart: %v", err)
	}
	// Strip optional subchart dependencies so offline lint/template works without GHCR.
	chartYAMLPath := filepath.Join(chartCopy, "Chart.yaml")
	rawChartYAML, err := os.ReadFile(chartYAMLPath)
	if err != nil {
		t.Fatalf("read Chart.yaml: %v", err)
	}
	if idx := strings.Index(string(rawChartYAML), "\ndependencies:"); idx >= 0 {
		rawChartYAML = rawChartYAML[:idx+1]
	}
	if err := os.WriteFile(chartYAMLPath, rawChartYAML, 0o600); err != nil {
		t.Fatalf("write Chart.yaml: %v", err)
	}
	_ = os.RemoveAll(filepath.Join(chartCopy, "charts"))
	_ = os.Remove(filepath.Join(chartCopy, "Chart.lock"))

	// 1. Strict Helm lint must pass.
	if out, err := exec.Command(helmBin, "lint", "--strict", chartCopy).CombinedOutput(); err != nil {
		t.Fatalf("helm lint --strict failed: %v\n%s", err, out)
	}

	cases := []struct {
		name             string
		setArgs          []string
		wantDeployments  int
		wantChartmuseum  bool
		wantPVC          bool
		wantSeedImage    string
		wantServiceMon   bool
		wantPDB          bool
		wantStackManager bool
	}{
		{
			name:             "default-ha-with-chartmuseum-and-servicemonitor",
			setArgs:          []string{"--set", "replicaCount=2", "--set", "metrics.serviceMonitor.enabled=true"},
			wantDeployments:  2,
			wantChartmuseum:  true,
			wantServiceMon:   true,
			wantPDB:          true,
			wantStackManager: false,
		},
		{
			name: "chartmuseum-persistence-seed-and-stack-manager-enabled",
			setArgs: []string{
				"--set", "replicaCount=1",
				"--set", "chartmuseum.persistence.enabled=true",
				"--set", "chartmuseum.seedImage=ghcr.io/modelsphere/charts:v1.0.0",
				"--set", "stackManager.enabled=true",
			},
			wantDeployments:  2,
			wantChartmuseum:  true,
			wantPVC:          true,
			wantSeedImage:    "ghcr.io/modelsphere/charts:v1.0.0",
			wantStackManager: true,
		},
		{
			name:             "chartmuseum-disabled-and-stack-manager-disabled",
			setArgs:          []string{"--set", "chartmuseum.enabled=false", "--set", "stackManager.enabled=false"},
			wantDeployments:  1,
			wantChartmuseum:  false,
			wantPDB:          true,
			wantStackManager: false,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			args := append([]string{"template", "console", chartCopy, "--namespace", "modelsphere-system"}, tc.setArgs...)
			cmd := exec.Command(helmBin, args...)
			var stderr bytes.Buffer
			cmd.Stderr = &stderr
			out, err := cmd.Output()
			if err != nil {
				t.Fatalf("helm template failed: %v\n%s", err, stderr.String())
			}

			docs := parseRenderedYAML(t, out)
			var (
				deployments     []renderedDoc
				services        []renderedDoc
				pdbs            []renderedDoc
				serviceMonitors []renderedDoc
				pvcs            []renderedDoc
			)
			for _, d := range docs {
				switch d.Kind {
				case "Deployment":
					deployments = append(deployments, d)
				case "Service":
					services = append(services, d)
				case "PodDisruptionBudget":
					pdbs = append(pdbs, d)
				case "ServiceMonitor":
					serviceMonitors = append(serviceMonitors, d)
				case "PersistentVolumeClaim":
					pvcs = append(pvcs, d)
				}
			}

			if len(deployments) != tc.wantDeployments {
				t.Fatalf("got %d deployments, want %d", len(deployments), tc.wantDeployments)
			}
			if tc.wantPVC && len(pvcs) != 1 {
				t.Fatalf("got %d PVCs, want 1", len(pvcs))
			}

			// Invariant 1: Every Deployment's selector must match ONLY its own Pod template labels.
			for _, dep := range deployments {
				sel := nestedStringMap(dep.Spec, "selector", "matchLabels")
				if len(sel) == 0 {
					t.Fatalf("Deployment %s has empty selector.matchLabels", dep.Metadata.Name)
				}
				var matched []string
				for _, target := range deployments {
					podLabels := nestedStringMap(target.Spec, "template", "metadata", "labels")
					if selectorMatches(sel, podLabels) {
						matched = append(matched, target.Metadata.Name)
					}
				}
				if len(matched) != 1 || matched[0] != dep.Metadata.Name {
					t.Fatalf("Deployment %s selector %v matched deployments %v; must match exclusively itself", dep.Metadata.Name, sel, matched)
				}
			}

			// Invariant 2: Every Service must select EXACTLY ONE Deployment (prevents cross-workload traffic routing).
			for _, svc := range services {
				sel := nestedStringMap(svc.Spec, "selector")
				if len(sel) == 0 {
					t.Fatalf("Service %s has empty selector", svc.Metadata.Name)
				}
				var matched []string
				for _, dep := range deployments {
					podLabels := nestedStringMap(dep.Spec, "template", "metadata", "labels")
					if selectorMatches(sel, podLabels) {
						matched = append(matched, dep.Metadata.Name)
					}
				}
				if len(matched) != 1 {
					t.Fatalf("Service %s selector %v matched %d deployments (%v); must match exactly 1", svc.Metadata.Name, sel, len(matched), matched)
				}
				if strings.Contains(svc.Metadata.Name, "chartmuseum") && !strings.Contains(matched[0], "chartmuseum") {
					t.Fatalf("ChartMuseum Service %s routed to non-ChartMuseum Deployment %s", svc.Metadata.Name, matched[0])
				}
				if !strings.Contains(svc.Metadata.Name, "chartmuseum") && strings.Contains(matched[0], "chartmuseum") {
					t.Fatalf("Console Service %s routed to ChartMuseum Deployment %s", svc.Metadata.Name, matched[0])
				}
			}

			// Invariant 3: PDB must only match Console Deployment, never ChartMuseum.
			if tc.wantPDB {
				if len(pdbs) != 1 {
					t.Fatalf("got %d PDBs, want 1", len(pdbs))
				}
				sel := nestedStringMap(pdbs[0].Spec, "selector", "matchLabels")
				var matched []string
				for _, dep := range deployments {
					podLabels := nestedStringMap(dep.Spec, "template", "metadata", "labels")
					if selectorMatches(sel, podLabels) {
						matched = append(matched, dep.Metadata.Name)
					}
				}
				if len(matched) != 1 || strings.Contains(matched[0], "chartmuseum") {
					t.Fatalf("PDB %s selector %v matched %v; must only match Console Deployment", pdbs[0].Metadata.Name, sel, matched)
				}
			}

			// Invariant 4: ServiceMonitor must match ONLY the metrics Service, never ChartMuseum Service.
			if tc.wantServiceMon {
				if len(serviceMonitors) != 1 {
					t.Fatalf("got %d ServiceMonitors, want 1", len(serviceMonitors))
				}
				sel := nestedStringMap(serviceMonitors[0].Spec, "selector", "matchLabels")
				var matched []string
				for _, svc := range services {
					if selectorMatches(sel, svc.Metadata.Labels) {
						matched = append(matched, svc.Metadata.Name)
					}
				}
				if len(matched) != 1 || !strings.HasSuffix(matched[0], "-metrics") {
					t.Fatalf("ServiceMonitor %s selector %v matched services %v; must only match *-metrics", serviceMonitors[0].Metadata.Name, sel, matched)
				}
			}

			// Invariant 5: stackManager.enabled defaults to false; only renders *-stack-manager RBAC when explicitly enabled.
			var stackManagerDocs int
			for _, d := range docs {
				if strings.HasSuffix(d.Metadata.Name, "-stack-manager") {
					stackManagerDocs++
				}
			}
			if tc.wantStackManager && stackManagerDocs != 2 {
				t.Fatalf("stackManager.enabled=true expected 2 stack-manager RBAC objects (ClusterRole+Binding), got %d", stackManagerDocs)
			}
			if !tc.wantStackManager && stackManagerDocs != 0 {
				t.Fatalf("stackManager.enabled=false/default must not render stack-manager RBAC, got %d objects", stackManagerDocs)
			}
			if tc.wantChartmuseum && strings.Contains(string(out), ".svc.cluster.local:") {
				t.Fatalf("rendered chartMuseumURL must not hardcode .cluster.local")
			}

			// Invariant 6: ChartMuseum metadata isolation + explicit args (no DISABLE_API) + optional seed-charts initContainer.
			var cmDep *renderedDoc
			for i := range docs {
				d := docs[i]
				if !strings.Contains(d.Metadata.Name, "chartmuseum") {
					continue
				}
				if d.Metadata.Labels["app.kubernetes.io/name"] == "console" {
					t.Fatalf("%s %s must not carry app.kubernetes.io/name=console", d.Kind, d.Metadata.Name)
				}
				if d.Kind == "Deployment" {
					copyDoc := d
					cmDep = &copyDoc
				}
			}
			if tc.wantChartmuseum {
				if cmDep == nil {
					t.Fatal("expected ChartMuseum Deployment to be rendered")
				}
				podSpec := nestedMap(cmDep.Spec, "template", "spec")
				containers := nestedSlice(podSpec, "containers")
				if len(containers) != 1 {
					t.Fatalf("ChartMuseum Deployment got %d containers, want 1", len(containers))
				}
				cmContainer := asStringMap(containers[0])
				argsStr := strings.Join(asStringSlice(cmContainer["args"]), " ")
				if !strings.Contains(argsStr, "--storage=local") {
					t.Fatalf("ChartMuseum args %q missing required --storage=local", argsStr)
				}
				if strings.Contains(argsStr, "--allow-overwrite") {
					t.Fatalf("ChartMuseum args %q must not enable --allow-overwrite by default", argsStr)
				}
				var hasAuthUser, hasAuthPass bool
				for _, envItem := range nestedSlice(cmContainer, "env") {
					switch name, _ := asStringMap(envItem)["name"].(string); name {
					case "DISABLE_API":
						t.Fatal("ChartMuseum must not set DISABLE_API env var (can disable /api/charts)")
					case "BASIC_AUTH_USER":
						hasAuthUser = true
					case "BASIC_AUTH_PASS":
						hasAuthPass = true
					}
				}
				if !hasAuthUser || !hasAuthPass {
					t.Fatalf("ChartMuseum container must set BASIC_AUTH_USER and BASIC_AUTH_PASS by default (user=%v pass=%v)", hasAuthUser, hasAuthPass)
				}
				inits := nestedSlice(podSpec, "initContainers")
				if tc.wantSeedImage != "" {
					if len(inits) != 1 {
						t.Fatalf("expected 1 seed-charts initContainer, got %d", len(inits))
					}
					if img, _ := asStringMap(inits[0])["image"].(string); img != tc.wantSeedImage {
						t.Fatalf("seed-charts image = %q, want %q", img, tc.wantSeedImage)
					}
					cmdJoined := strings.Join(asStringSlice(asStringMap(inits[0])["command"]), " ")
					if !strings.Contains(cmdJoined, "chown -R 1000:0 /storage") {
						t.Fatalf("seed-charts must chown /storage to uid 1000 so ChartMuseum can overwrite uploads")
					}
				} else if len(inits) != 0 {
					t.Fatalf("unexpected initContainers when seedImage is empty: %d", len(inits))
				}
			}
		})
	}
}

func TestUpgradeStackChartIsolatesRemoteRepoWorkdir(t *testing.T) {
	// Create a cwd containing a same-named directory ("swiss") without Chart.yaml,
	// reproducing the real Helm shadowing trap when running inside a multi-repo workspace.
	workspace := t.TempDir()
	if err := os.Mkdir(filepath.Join(workspace, "swiss"), 0o755); err != nil {
		t.Fatal(err)
	}
	relValues := "vals.yaml"
	if err := os.WriteFile(filepath.Join(workspace, relValues), []byte("replicaCount: 1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	relKubeconfig := "kube.yaml"
	if err := os.WriteFile(filepath.Join(workspace, relKubeconfig), []byte("apiVersion: v1\n"), 0o600); err != nil {
		t.Fatal(err)
	}

	fakeHelm := filepath.Join(t.TempDir(), "helm")
	script := `#!/bin/sh
set -eu
if [ -d "./swiss" ]; then
  echo "ERROR: helm ran in cwd containing ./swiss directory" >&2
  exit 1
fi
for arg in "$@"; do
  case "$arg" in
    *vals.yaml|*kube.yaml)
      if [ ! -f "$arg" ]; then
        echo "ERROR: path not readable from isolated dir: $arg" >&2
        exit 1
      fi
      ;;
  esac
done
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

	runner := Runner{
		HelmPath:       fakeHelm,
		Kubeconfig:     relKubeconfig,
		CommandTimeout: 10 * time.Second,
	}
	if err := runner.UpgradeStackChart(
		context.Background(),
		"swiss",
		"swiss",
		"http://console-chartmuseum.modelsphere-system.svc:8080",
		"0.7.5",
		"modelsphere-system",
		[]string{relValues},
		false,
		10*time.Second,
	); err != nil {
		t.Fatalf("UpgradeStackChart failed in shadowed cwd: %v", err)
	}
}

func parseRenderedYAML(t *testing.T, raw []byte) []renderedDoc {
	t.Helper()
	dec := yaml.NewDecoder(bytes.NewReader(raw))
	var docs []renderedDoc
	for {
		var doc renderedDoc
		err := dec.Decode(&doc)
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("decode rendered YAML: %v", err)
		}
		if doc.Kind == "" {
			continue
		}
		docs = append(docs, doc)
	}
	return docs
}

func selectorMatches(selector, labels map[string]string) bool {
	if len(selector) == 0 {
		return false
	}
	for k, v := range selector {
		if labels[k] != v {
			return false
		}
	}
	return true
}

func nestedMap(m map[string]any, keys ...string) map[string]any {
	cur := m
	for _, k := range keys {
		next, ok := cur[k]
		if !ok {
			return nil
		}
		cur = asStringMap(next)
		if cur == nil {
			return nil
		}
	}
	return cur
}

func nestedStringMap(m map[string]any, keys ...string) map[string]string {
	raw := nestedMap(m, keys...)
	if raw == nil {
		return nil
	}
	out := make(map[string]string, len(raw))
	for k, v := range raw {
		if s, ok := v.(string); ok {
			out[k] = s
		}
	}
	return out
}

func nestedSlice(m map[string]any, key string) []any {
	if m == nil {
		return nil
	}
	s, _ := m[key].([]any)
	return s
}

func asStringMap(v any) map[string]any {
	m, _ := v.(map[string]any)
	return m
}

func asStringSlice(v any) []string {
	items, _ := v.([]any)
	out := make([]string, 0, len(items))
	for _, item := range items {
		if s, ok := item.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

func copyDirTree(src, dst string) error {
	return filepath.Walk(src, func(path string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, path)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		if info.IsDir() {
			return os.MkdirAll(target, info.Mode())
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		return os.WriteFile(target, data, info.Mode())
	})
}
