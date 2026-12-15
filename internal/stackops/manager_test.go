package stackops

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"encoding/base64"
	"log/slog"
	"os"
	"path/filepath"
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
