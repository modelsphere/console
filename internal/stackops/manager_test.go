package stackops

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/config"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8sfake "k8s.io/client-go/kubernetes/fake"
)

func TestClaimInstallJobCoordinatesAcrossReplicas(t *testing.T) {
	typed := k8sfake.NewSimpleClientset()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		pluginGVR: "PluginList",
	})
	kube := cluster.NewKubeFrom(dyn).WithTyped(typed)
	cfg := config.Platform{Namespace: "modelsphere-system", ReleaseName: "console"}

	replicaA := New(kube, cfg, "0.3.0", slog.Default())
	replicaB := New(kube, cfg, "0.3.0", slog.Default())

	now := time.Now().UTC()
	jobA := JobStatus{ID: "job-a", Phase: "running", OwnerPod: "console-0", StartedAt: now, UpdatedAt: now}
	gotA, startedA, err := replicaA.claimInstallJob(context.Background(), jobA)
	if err != nil || !startedA || gotA.ID != "job-a" {
		t.Fatalf("replicaA claim = (%+v, %v, %v), want started job-a", gotA, startedA, err)
	}

	// Second replica must observe replicaA's active job instead of launching a concurrent install.
	jobB := JobStatus{ID: "job-b", Phase: "running", OwnerPod: "console-1", StartedAt: now, UpdatedAt: now}
	gotB, startedB, err := replicaB.claimInstallJob(context.Background(), jobB)
	if err != nil || startedB || gotB.ID != "job-a" {
		t.Fatalf("replicaB claim = (%+v, %v, %v), want existing job-a with started=false", gotB, startedB, err)
	}

	// Status served from replicaB must reflect the persisted job.
	st, err := replicaB.Status(context.Background())
	if err != nil || st.Job == nil || st.Job.ID != "job-a" {
		t.Fatalf("replicaB status = (%+v, %v), want job-a", st.Job, err)
	}
}

func TestInstallPluginUsesChartVersionAndRefreshesCLIOwnedCR(t *testing.T) {
	typed := k8sfake.NewSimpleClientset()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		pluginGVR: "PluginList",
	})
	kube := cluster.NewKubeFrom(dyn).WithTyped(typed)

	fakeHelm := filepath.Join(t.TempDir(), "helm")
	if err := os.WriteFile(fakeHelm, []byte("#!/bin/sh\nexit 0\n"), 0o755); err != nil {
		t.Fatal(err)
	}

	mgr := New(kube, config.Platform{
		Namespace:      "modelsphere-system",
		ReleaseName:    "console",
		ChartMuseumURL: "http://console-console-chartmuseum.modelsphere-system.svc.cluster.local:8080",
		HelmPath:       fakeHelm,
	}, "0.3.0", slog.Default())

	// Archive where Chart.yaml version (1.0.0) intentionally differs from plugin.yaml version (1.2.0).
	tgzV1 := makePluginArchive(t, "canaryd", "1.0.0", "modelsphere.dev", "canary", "1.2.0")
	res1, err := mgr.InstallPlugin(context.Background(), PluginInstallRequest{
		ArchiveBase64: base64.StdEncoding.EncodeToString(tgzV1),
		Register:      true,
	})
	if err != nil {
		t.Fatalf("InstallPlugin v1 error = %v", err)
	}
	if res1.Version != "1.0.0" || !res1.Registered {
		t.Fatalf("unexpected v1 result: %+v", res1)
	}
	obj, err := dyn.Resource(pluginGVR).Get(context.Background(), "modelsphere.dev--canary", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	ver, _, _ := unstructured.NestedString(obj.Object, "spec", "version")
	if ver != "1.0.0" {
		t.Fatalf("Plugin CR spec.version = %q, want Chart.yaml version 1.0.0", ver)
	}

	// Upgrading CLI/Console-managed Plugin CR must refresh spec.version to 1.1.0.
	tgzV2 := makePluginArchive(t, "canaryd", "1.1.0", "modelsphere.dev", "canary", "1.3.0")
	if _, err := mgr.InstallPlugin(context.Background(), PluginInstallRequest{
		ArchiveBase64: base64.StdEncoding.EncodeToString(tgzV2),
		Register:      true,
	}); err != nil {
		t.Fatalf("InstallPlugin v2 error = %v", err)
	}
	obj2, err := dyn.Resource(pluginGVR).Get(context.Background(), "modelsphere.dev--canary", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	ver2, _, _ := unstructured.NestedString(obj2.Object, "spec", "version")
	if ver2 != "1.1.0" {
		t.Fatalf("upgraded Plugin CR spec.version = %q, want 1.1.0", ver2)
	}
}

func TestStartInstallWaitsForChartMuseumBeforeResolvingVersions(t *testing.T) {
	typed := k8sfake.NewSimpleClientset()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		pluginGVR: "PluginList",
	})
	kube := cluster.NewKubeFrom(dyn).WithTyped(typed)

	var calls atomic.Int32
	cmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/charts" {
			http.NotFound(w, r)
			return
		}
		// Simulate ChartMuseum still seeding on the first poll, then serving real charts.
		if calls.Add(1) == 1 {
			_, _ = w.Write([]byte(`{}`))
			return
		}
		_, _ = w.Write([]byte(`{
			"console": [{"version":"0.3.1"}],
			"swiss": [{"version":"0.7.4"}],
			"openresty": [{"version":"0.1.28"}],
			"autoconfig": [{"version":"0.5.2"}],
			"llmscaleoperator": [{"version":"0.5.1"}],
			"llm-slo-decision-gen": [{"version":"0.3.1"}],
			"model-store": [{"version":"0.3.4"}],
			"console-inference-fleets": [{"version":"0.3.5"}]
		}`))
	}))
	defer cmSrv.Close()

	argsLog := filepath.Join(t.TempDir(), "helm-calls.log")
	fakeHelm := filepath.Join(t.TempDir(), "helm")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + argsLog + "\necho '[]'\n"
	if err := os.WriteFile(fakeHelm, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	mgr := New(kube, config.Platform{
		Namespace:      "modelsphere-system",
		ReleaseName:    "console",
		ChartMuseumURL: cmSrv.URL,
		HelmPath:       fakeHelm,
	}, "0.3.1", slog.Default())

	job, started, err := mgr.StartInstall(InstallRequest{})
	if err != nil || !started {
		t.Fatalf("StartInstall() = (%+v, %v, %v), want started job", job, started, err)
	}

	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		st, err := mgr.Status(context.Background())
		if err == nil && st.Job != nil {
			if st.Job.Phase == "failed" {
				t.Fatalf("install job failed: %s", st.Job.Error)
			}
			allDone := len(st.Job.Steps) > 0
			got := map[string]string{}
			for _, s := range st.Job.Steps {
				got[s.Component] = s.Version
				if s.Phase != "succeeded" {
					allDone = false
				}
			}
			if allDone {
				if got["model-store"] != "0.3.4" || got["inference-fleets"] != "0.3.5" || got["autoconfig"] != "0.5.2" {
					t.Fatalf("expected ChartMuseum discovered versions after readiness wait, got %+v", got)
				}
				rawCalls, err := os.ReadFile(argsLog)
				if err != nil {
					t.Fatal(err)
				}
				callsText := string(rawCalls)
				for _, want := range []string{"--version 0.3.4", "--version 0.3.5", "--version 0.5.2"} {
					if !bytes.Contains(rawCalls, []byte(want)) {
						t.Fatalf("helm invocations missing %q:\n%s", want, callsText)
					}
				}
				profileCM, err := typed.CoreV1().ConfigMaps("modelsphere-system").Get(context.Background(), "swissd-profile", metav1.GetOptions{})
				if err != nil {
					t.Fatalf("get swissd-profile: %v", err)
				}
				if want := "chartRepo: " + cmSrv.URL + "/"; !strings.Contains(profileCM.Data["profile.yaml"], want) {
					t.Fatalf("seeded swissd-profile missing %q:\n%s", want, profileCM.Data["profile.yaml"])
				}
				return
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("timed out waiting for deferred ChartMuseum install steps to succeed")
}

func TestStartInstallWithVersionsYAMLUsesUpstreamRepoWhenChartMuseumUnseeded(t *testing.T) {
	typed := k8sfake.NewSimpleClientset()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		pluginGVR: "PluginList",
	})
	kube := cluster.NewKubeFrom(dyn).WithTyped(typed)

	// Empty in-cluster ChartMuseum (simulating unseeded `modelsphere install --versions default.yaml`).
	emptyCM := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte(`{}`))
	}))
	defer emptyCM.Close()

	argsLog := filepath.Join(t.TempDir(), "helm-calls.log")
	fakeHelm := filepath.Join(t.TempDir(), "helm")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + argsLog + "\necho '[]'\n"
	if err := os.WriteFile(fakeHelm, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	mgr := New(kube, config.Platform{
		Namespace:      "modelsphere-system",
		ReleaseName:    "console",
		ChartMuseumURL: emptyCM.URL,
		HelmPath:       fakeHelm,
	}, "0.3.1", slog.Default())

	versionsYAML := `versions:
  console: "0.3.1"
  swiss: "0.7.4"
  openresty: "0.1.28"
  autoconfig: "0.5.1"
  llmOperator: "0.5.1"
  llmslo: "0.3.1"
  modelStore: "0.3.0"
  consoleInferenceFleets: "0.3.0"
`
	job, started, err := mgr.StartInstall(InstallRequest{VersionsYAML: versionsYAML})
	if err != nil || !started {
		t.Fatalf("StartInstall() = (%+v, %v, %v), want started job", job, started, err)
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st, err := mgr.Status(context.Background())
		if err == nil && st.Job != nil {
			if st.Job.Phase == "failed" {
				t.Fatalf("install job failed: %s", st.Job.Error)
			}
			allDone := len(st.Job.Steps) > 0
			for _, s := range st.Job.Steps {
				if s.Phase != "succeeded" {
					allDone = false
				}
			}
			if allDone {
				rawCalls, err := os.ReadFile(argsLog)
				if err != nil {
					t.Fatal(err)
				}
				if !bytes.Contains(rawCalls, []byte("--repo https://modelsphere.github.io/helm-charts")) {
					t.Fatalf("expected upstream helm-charts repo when ChartMuseum is unseeded:\n%s", string(rawCalls))
				}
				profileCM, err := typed.CoreV1().ConfigMaps("modelsphere-system").Get(context.Background(), "swissd-profile", metav1.GetOptions{})
				if err != nil {
					t.Fatalf("get swissd-profile: %v", err)
				}
				profile := profileCM.Data["profile.yaml"]
				if !strings.Contains(profile, "chartRepo: https://modelsphere.github.io/helm-charts/") || strings.Contains(profile, emptyCM.URL) {
					t.Fatalf("online swissd-profile must use upstream chartRepo instead of built-in ChartMuseum:\n%s", profile)
				}
				return
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("timed out waiting for versions-only install job to route to upstream helm repo")
}

func TestStartInstallWithPartialVersionsDiscoversMissingFromChartRepo(t *testing.T) {
	typed := k8sfake.NewSimpleClientset()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		pluginGVR: "PluginList",
	})
	kube := cluster.NewKubeFrom(dyn).WithTyped(typed)

	repoSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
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
			"console-inference-fleets": [{"version":"0.3.1"}]
		}`))
	}))
	defer repoSrv.Close()

	argsLog := filepath.Join(t.TempDir(), "helm-calls.log")
	fakeHelm := filepath.Join(t.TempDir(), "helm")
	script := "#!/bin/sh\nprintf '%s\\n' \"$*\" >> " + argsLog + "\necho '[]'\n"
	if err := os.WriteFile(fakeHelm, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	mgr := New(kube, config.Platform{
		Namespace:   "modelsphere-system",
		ReleaseName: "console",
		HelmPath:    fakeHelm,
	}, "0.3.1", slog.Default())

	// Partial override: only pin modelStore and swiss; the rest must be discovered from repoSrv.
	partialVersions := `versions:
  swiss: "0.7.9"
  modelStore: "0.3.8"
`
	job, started, err := mgr.StartInstall(InstallRequest{
		ChartRepo:    repoSrv.URL,
		VersionsYAML: partialVersions,
	})
	if err != nil || !started {
		t.Fatalf("StartInstall() = (%+v, %v, %v), want started job", job, started, err)
	}

	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st, err := mgr.Status(context.Background())
		if err == nil && st.Job != nil {
			if st.Job.Phase == "failed" {
				t.Fatalf("install job failed: %s", st.Job.Error)
			}
			allDone := len(st.Job.Steps) > 0
			got := map[string]string{}
			for _, s := range st.Job.Steps {
				got[s.Component] = s.Version
				if s.Phase != "succeeded" {
					allDone = false
				}
			}
			if allDone {
				if got["swiss"] != "0.7.9" || got["model-store"] != "0.3.8" {
					t.Fatalf("expected pinned overrides swiss=0.7.9 & model-store=0.3.8, got %+v", got)
				}
				if got["inference-fleets"] != "0.3.1" || got["autoconfig"] != "0.5.2" {
					t.Fatalf("expected repo-discovered versions for unpinned components, got %+v", got)
				}
				return
			}
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatal("timed out waiting for partial-versions install job to succeed")
}

func TestChartMuseumBasicAuthScopedToInClusterRepo(t *testing.T) {
	const wantUser, wantPass = "console", "super-secret-pass"
	var gotListAuth, gotUploadAuth atomic.Bool

	cmSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, pass, ok := r.BasicAuth()
		if !ok || user != wantUser || pass != wantPass {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/charts":
			gotListAuth.Store(true)
			_, _ = w.Write([]byte(`{"demo":[{"version":"1.0.0"}]}`))
		case r.Method == http.MethodPost && r.URL.Path == "/api/charts":
			gotUploadAuth.Store(true)
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"saved":true}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer cmSrv.Close()

	var externalSawAuth atomic.Bool
	externalSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "" {
			externalSawAuth.Store(true)
		}
		_, _ = w.Write([]byte(`{}`))
	}))
	defer externalSrv.Close()

	argsLog := filepath.Join(t.TempDir(), "helm-args.log")
	fakeHelm := filepath.Join(t.TempDir(), "helm")
	script := "#!/bin/sh\necho \"$@\" >> " + argsLog + "\nexit 0\n"
	if err := os.WriteFile(fakeHelm, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	typed := k8sfake.NewSimpleClientset()
	dyn := dynamicfake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		pluginGVR: "PluginList",
	})
	mgr := New(cluster.NewKubeFrom(dyn).WithTyped(typed), config.Platform{
		Namespace:           "modelsphere-system",
		ReleaseName:         "console",
		ChartMuseumURL:      cmSrv.URL,
		ChartMuseumUsername: wantUser,
		ChartMuseumPassword: wantPass,
		HelmPath:            fakeHelm,
	}, "0.3.2", slog.Default())

	charts, err := mgr.listChartMuseumCharts(context.Background(), cmSrv.URL)
	if err != nil || len(charts) != 1 || charts[0] != "demo" || !gotListAuth.Load() {
		t.Fatalf("listChartMuseumCharts = (%v, %v), gotListAuth=%v", charts, err, gotListAuth.Load())
	}

	tgz := makePluginArchive(t, "demo", "1.0.0", "modelsphere.dev", "demo", "1.0.0")
	if _, err := mgr.UploadChart(context.Background(), tgz, false); err != nil || !gotUploadAuth.Load() {
		t.Fatalf("UploadChart err=%v, gotUploadAuth=%v", err, gotUploadAuth.Load())
	}

	// Requests to an external repository must never receive ChartMuseum credentials.
	if _, err := mgr.listChartMuseumCharts(context.Background(), externalSrv.URL); err != nil {
		t.Fatalf("external listChartMuseumCharts err=%v", err)
	}
	if externalSawAuth.Load() {
		t.Fatal("ChartMuseum Basic Auth credentials leaked to external repository")
	}

	if err := mgr.helmUpgradeInstall(context.Background(), "demo-cm", "demo", cmSrv.URL, "1.0.0", "modelsphere-system", nil, time.Minute); err != nil {
		t.Fatalf("helmUpgradeInstall chartmuseum err=%v", err)
	}
	if err := mgr.helmUpgradeInstall(context.Background(), "demo-ext", "demo", externalSrv.URL, "1.0.0", "modelsphere-system", nil, time.Minute); err != nil {
		t.Fatalf("helmUpgradeInstall external err=%v", err)
	}

	raw, err := os.ReadFile(argsLog)
	if err != nil {
		t.Fatal(err)
	}
	lines := bytes.Split(bytes.TrimSpace(raw), []byte("\n"))
	if len(lines) != 2 {
		t.Fatalf("expected 2 helm invocations, got %d:\n%s", len(lines), string(raw))
	}
	if !bytes.Contains(lines[0], []byte("--username "+wantUser+" --password "+wantPass)) {
		t.Fatalf("in-cluster ChartMuseum helm invocation missing Basic Auth flags: %s", string(lines[0]))
	}
	if bytes.Contains(lines[1], []byte("--username")) || bytes.Contains(lines[1], []byte(wantPass)) {
		t.Fatalf("external repo helm invocation must not receive ChartMuseum credentials: %s", string(lines[1]))
	}
}

func TestEnsureDefaultSwissProfileChartRepoNormalization(t *testing.T) {
	for _, tc := range []struct {
		name  string
		input string
		want  string
	}{
		{name: "empty defaults to upstream", input: "", want: "chartRepo: https://modelsphere.github.io/helm-charts/"},
		{name: "oci omits trailing slash", input: "oci://ghcr.io/modelsphere/charts/", want: "chartRepo: oci://ghcr.io/modelsphere/charts\n"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			typed := k8sfake.NewSimpleClientset()
			mgr := New(cluster.NewKubeFrom(nil).WithTyped(typed), config.Platform{
				Namespace:      "modelsphere-system",
				ReleaseName:    "console",
				ChartMuseumURL: "http://console-console-chartmuseum.modelsphere-system.svc:8080",
			}, "0.3.2", slog.Default())
			if err := mgr.ensureDefaultSwissProfile(context.Background(), "modelsphere-system", "llm-route", tc.input); err != nil {
				t.Fatalf("ensureDefaultSwissProfile(%q): %v", tc.input, err)
			}
			cm, err := typed.CoreV1().ConfigMaps("modelsphere-system").Get(context.Background(), "swissd-profile", metav1.GetOptions{})
			if err != nil {
				t.Fatalf("get swissd-profile: %v", err)
			}
			if !strings.Contains(cm.Data["profile.yaml"], tc.want) {
				t.Fatalf("profile.yaml missing %q:\n%s", tc.want, cm.Data["profile.yaml"])
			}
		})
	}
}

func makePluginArchive(t *testing.T, chartName, chartVer, group, pluginName, pluginVer string) []byte {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	files := map[string]string{
		chartName + "/Chart.yaml":  "apiVersion: v2\nname: " + chartName + "\nversion: " + chartVer + "\n",
		chartName + "/plugin.yaml": "apiVersion: v1\ngroup: " + group + "\nname: " + pluginName + "\nversion: " + pluginVer + "\ndisplayName: Canary\ndescription: Test plugin\n",
	}
	for name, body := range files {
		hdr := &tar.Header{Name: name, Mode: 0o644, Size: int64(len(body))}
		if err := tw.WriteHeader(hdr); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}
