package pluginregistry

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"github.com/modelsphere/console/internal/iam"
	"helm.sh/helm/v3/pkg/chart"
	"helm.sh/helm/v3/pkg/release"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic/fake"
	k8sfake "k8s.io/client-go/kubernetes/fake"
	k8stesting "k8s.io/client-go/testing"
	"k8s.io/client-go/tools/cache"
)

func registeredPlugin() *pluginapi.Plugin {
	return &pluginapi.Plugin{TypeMeta: metav1.TypeMeta{APIVersion: pluginapi.GroupVersion.String(), Kind: "Plugin"}, ObjectMeta: metav1.ObjectMeta{Name: "modelsphere.dev--example", Generation: 1}, Spec: pluginapi.PluginSpec{Enabled: true, Type: pluginapi.PluginTypeHelm, Scope: "platform", Version: "1.0.0", Chart: pluginapi.ChartConfig{Name: "example", Namespace: "console-system", ReleaseName: "example"}}}
}

func installedRelease() *release.Release {
	return &release.Release{Name: "example", Version: 1, Info: &release.Info{Status: release.StatusDeployed}, Chart: &chart.Chart{Metadata: &chart.Metadata{Name: "example", Version: "1.0.0"}, Files: []*chart.File{
		{Name: "plugin.yaml", Data: []byte("name: example\ngroup: modelsphere.dev\napiVersion: v1\nversion: 1.2.0\nfrontend:\n  type: component\n  runtime: remote\n  entry: index.js\n")},
		{Name: "frontend/index.js", Data: []byte("registered entry")},
	}}}
}

func registryFixture(t *testing.T) (*Registry, cache.Store, *pluginapi.Plugin) {
	t.Helper()
	plugin := registeredPlugin()
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(plugin)
	if err != nil {
		t.Fatal(err)
	}
	client := fake.NewSimpleDynamicClientWithCustomListKinds(runtime.NewScheme(), map[schema.GroupVersionResource]string{
		pluginapi.Resource:    "PluginList",
		iam.ReverseProxiesGVR: "ReverseProxyList",
	}, &unstructured.Unstructured{Object: raw})
	registry := New(client, func(context.Context, string, string) (*release.Release, error) { return installedRelease(), nil }, slog.New(slog.DiscardHandler))
	store := cache.NewStore(cache.MetaNamespaceKeyFunc)
	updateStore(t, store, plugin)
	return registry, store, plugin
}

func updateStore(t *testing.T, store cache.Store, plugin *pluginapi.Plugin) {
	t.Helper()
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(plugin)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Update(&unstructured.Unstructured{Object: raw}); err != nil {
		t.Fatal(err)
	}
}

func TestBackendOnlyAndConventionFrontendRegistration(t *testing.T) {
	t.Run("backend-only plugin installs with nil frontendStatus", func(t *testing.T) {
		registry, store, plugin := registryFixture(t)
		registry.read = func(context.Context, string, string) (*release.Release, error) {
			return &release.Release{
				Name:    "example",
				Version: 2,
				Info:    &release.Info{Status: release.StatusDeployed},
				Chart: &chart.Chart{
					Metadata: &chart.Metadata{Name: "example", Version: "1.0.0"},
					Files: []*chart.File{
						{Name: "plugin.yaml", Data: []byte("name: example\ngroup: modelsphere.dev\napiVersion: v1\nversion: 1.2.0\n")},
					},
				},
			}, nil
		}
		if err := registry.reconcile(context.Background(), plugin.Name, store); err != nil {
			t.Fatalf("reconcile() error = %v", err)
		}
		entries := registry.Entries()
		if len(entries) != 1 {
			t.Fatalf("entries = %d, want 1", len(entries))
		}
		if entries[0].Plugin.Status.Phase != pluginapi.PluginPhaseInstalled {
			t.Fatalf("phase = %q, want Installed", entries[0].Plugin.Status.Phase)
		}
		if entries[0].Plugin.Status.FrontendStatus != nil {
			t.Fatalf("expected nil FrontendStatus, got %+v", entries[0].Plugin.Status.FrontendStatus)
		}
	})

	t.Run("convention frontend/index.umd.js auto-discovers without plugin.yaml frontend block", func(t *testing.T) {
		registry, store, plugin := registryFixture(t)
		registry.read = func(context.Context, string, string) (*release.Release, error) {
			return &release.Release{
				Name:    "example",
				Version: 3,
				Info:    &release.Info{Status: release.StatusDeployed},
				Chart: &chart.Chart{
					Metadata: &chart.Metadata{Name: "example", Version: "1.0.0"},
					Files: []*chart.File{
						{Name: "plugin.yaml", Data: []byte("name: example\ngroup: modelsphere.dev\napiVersion: v1\nversion: 1.2.0\n")},
						{Name: "frontend/index.umd.js", Data: []byte("console.log('hi')")},
					},
				},
			}, nil
		}
		if err := registry.reconcile(context.Background(), plugin.Name, store); err != nil {
			t.Fatalf("reconcile() error = %v", err)
		}
		entries := registry.Entries()
		if len(entries) != 1 {
			t.Fatalf("entries = %d, want 1", len(entries))
		}
		fs := entries[0].Plugin.Status.FrontendStatus
		if fs == nil || !fs.Distributed || !strings.HasSuffix(fs.EntryURL, "/index.umd.js") {
			t.Fatalf("unexpected FrontendStatus: %+v", fs)
		}
	})
}

func TestRegistrationDisableDeleteAndRestart(t *testing.T) {
	registry, store, plugin := registryFixture(t)
	ctx := t.Context()
	if err := registry.reconcile(ctx, plugin.Name, store); err != nil {
		t.Fatal(err)
	}
	entries := registry.Entries()
	if len(entries) != 1 || string(entries[0].Files["index.js"]) != "registered entry" {
		t.Fatal("registration not published")
	}
	if entries[0].Plugin.Status.ReleaseVersion != 1 {
		t.Fatal("actual release revision was lost")
	}
	plugin.Spec.Enabled = false
	updateStore(t, store, plugin)
	if err := registry.reconcile(ctx, plugin.Name, store); err != nil {
		t.Fatal(err)
	}
	if len(registry.Entries()) != 0 {
		t.Fatal("disabled registration is visible")
	}
	plugin.Spec.Enabled = true
	updateStore(t, store, plugin)
	if err := registry.reconcile(ctx, plugin.Name, store); err != nil {
		t.Fatal(err)
	}
	if err := store.Delete(plugin); err != nil {
		t.Fatal(err)
	}
	if err := registry.reconcile(ctx, plugin.Name, store); err != nil {
		t.Fatal(err)
	}
	if len(registry.Entries()) != 0 {
		t.Fatal("deleted registration remains visible")
	}
	fresh, store, plugin := registryFixture(t)
	if err := fresh.reconcile(ctx, plugin.Name, store); err != nil || len(fresh.Entries()) != 1 {
		t.Fatalf("restart did not rebuild registrations: %v", err)
	}
}

func TestMissingReleaseAndInvalidEntryFailClosed(t *testing.T) {
	registry, store, plugin := registryFixture(t)
	if err := registry.reconcile(t.Context(), plugin.Name, store); err != nil {
		t.Fatal(err)
	}
	registry.read = func(context.Context, string, string) (*release.Release, error) {
		return nil, errors.New("release unavailable")
	}
	if err := registry.reconcile(t.Context(), plugin.Name, store); err == nil {
		t.Fatal("missing release was accepted")
	}
	if len(registry.Entries()) != 0 {
		t.Fatal("failed registration still serves assets")
	}
	registry.read = func(context.Context, string, string) (*release.Release, error) {
		installed := installedRelease()
		installed.Chart.Files = installed.Chart.Files[:1]
		return installed, nil
	}
	if _, err := registry.load(t.Context(), plugin); err == nil {
		t.Fatal("missing entry was accepted")
	}
	registry.read = func(context.Context, string, string) (*release.Release, error) {
		installed := installedRelease()
		installed.Chart.Files[1].Name = "frontend/../secret"
		return installed, nil
	}
	if _, err := registry.load(t.Context(), plugin); err == nil {
		t.Fatal("unsafe frontend path was accepted")
	}
}

func TestWatchObservesManualCRCreateAndDelete(t *testing.T) {
	registry, _, plugin := registryFixture(t)
	if err := registry.client.Resource(pluginapi.Resource).Delete(t.Context(), plugin.Name, metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); registry.Run(ctx) }()
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(plugin)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := registry.client.Resource(pluginapi.Resource).Create(ctx, &unstructured.Unstructured{Object: raw}, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitEntries(t, registry, 1)
	if err := registry.client.Resource(pluginapi.Resource).Delete(ctx, plugin.Name, metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	waitEntries(t, registry, 0)
	cancel()
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("observer did not stop")
	}
}

func waitEntries(t *testing.T, registry *Registry, count int) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if len(registry.Entries()) == count {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatalf("entry count = %d, expected %d", len(registry.Entries()), count)
}

func TestStatusWriterDisabledSkipsClusterStatusWrites(t *testing.T) {
	registry, store, plugin := registryFixture(t)
	registry.SetStatusWriter(false)
	if err := registry.reconcile(t.Context(), plugin.Name, store); err != nil {
		t.Fatal(err)
	}
	if len(registry.Entries()) != 1 {
		t.Fatal("entry should still load locally when status writes are disabled")
	}
	got, err := registry.client.Resource(pluginapi.Resource).Get(t.Context(), plugin.Name, metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	phase, _, _ := unstructured.NestedString(got.Object, "status", "phase")
	if phase != "" {
		t.Fatalf("expected cluster status.phase to stay empty, got %q", phase)
	}
}

func TestStatusLeaderElectionWritesStatusAfterLeaseAcquired(t *testing.T) {
	registry, _, plugin := registryFixture(t)
	typed := k8sfake.NewSimpleClientset()
	registry.EnableStatusLeaderElection(StatusElection{
		Client:        typed,
		Namespace:     "console-system",
		Identity:      "console-0",
		LeaseDuration: 2 * time.Second,
		RenewDeadline: time.Second,
		RetryPeriod:   100 * time.Millisecond,
	})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); registry.Run(ctx) }()

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		got, err := registry.client.Resource(pluginapi.Resource).Get(ctx, plugin.Name, metav1.GetOptions{})
		if err == nil {
			phase, _, _ := unstructured.NestedString(got.Object, "status", "phase")
			if phase == string(pluginapi.PluginPhaseInstalled) {
				cancel()
				<-done
				return
			}
		}
		time.Sleep(20 * time.Millisecond)
	}
	cancel()
	<-done
	t.Fatal("leader did not publish Installed status")
}

func TestWatchObservesLiveReverseProxyCRs(t *testing.T) {
	registry, _, _ := registryFixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); registry.Run(ctx) }()
	waitEntries(t, registry, 1)

	pluginProxy := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": iam.Group + "/" + iam.Version,
		"kind":       "ReverseProxy",
		"metadata": map[string]any{
			"name":      "example-api",
			"namespace": "console-system",
			"annotations": map[string]any{
				helmReleaseNameAnnotation:      "example",
				helmReleaseNamespaceAnnotation: "console-system",
			},
		},
		"spec": map[string]any{
			"matcher":    map[string]any{"method": "*", "path": "/oapis/example.modelsphere.dev/v1/*"},
			"upstream":   map[string]any{"scheme": "http", "host": "example.console-system.svc", "port": int64(8080)},
			"directives": map[string]any{"authProxy": true, "stripPathPrefix": "/oapis/example.modelsphere.dev/v1"},
		},
	}}
	standaloneProxy := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": iam.Group + "/" + iam.Version,
		"kind":       "ReverseProxy",
		"metadata": map[string]any{
			"name":      "standalone-api",
			"namespace": "console-system",
		},
		"spec": map[string]any{
			"matcher":    map[string]any{"method": "GET", "path": "/oapis/custom.modelsphere.dev/v1/*"},
			"upstream":   map[string]any{"scheme": "http", "host": "custom.console-system.svc", "port": int64(8080)},
			"directives": map[string]any{"skipAuthentication": true},
		},
	}}
	helmStandaloneProxy := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": iam.Group + "/" + iam.Version,
		"kind":       "ReverseProxy",
		"metadata": map[string]any{
			"name":      "swiss-api",
			"namespace": "swiss-system",
			"labels": map[string]any{
				"modelsphere.dev/backend": "swiss",
			},
			"annotations": map[string]any{
				helmReleaseNameAnnotation:      "swiss",
				helmReleaseNamespaceAnnotation: "swiss-system",
			},
		},
		"spec": map[string]any{
			"matcher":    map[string]any{"method": "*", "path": "/oapis/swiss.modelsphere.dev/v1alpha1/*"},
			"upstream":   map[string]any{"scheme": "http", "host": "swiss.swiss-system.svc", "port": int64(80)},
			"directives": map[string]any{"authProxy": true},
		},
	}}
	if _, err := registry.client.Resource(iam.ReverseProxiesGVR).Namespace("console-system").Create(ctx, pluginProxy, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.client.Resource(iam.ReverseProxiesGVR).Namespace("console-system").Create(ctx, standaloneProxy, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.client.Resource(iam.ReverseProxiesGVR).Namespace("swiss-system").Create(ctx, helmStandaloneProxy, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		entries := registry.Entries()
		if len(entries) == 1 && len(entries[0].Routes) == 1 && len(registry.StandaloneRoutes()) == 2 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	entries := registry.Entries()
	if len(entries[0].Routes) != 1 || entries[0].Routes[0].Name != "example-api" {
		t.Fatalf("plugin routes = %+v", entries[0].Routes)
	}
	if standalone := registry.StandaloneRoutes(); len(standalone) != 2 || standalone[0].Name != "standalone-api" || standalone[1].Name != "swiss-api" {
		t.Fatalf("standalone routes = %+v", standalone)
	}

	if err := registry.client.Resource(iam.ReverseProxiesGVR).Namespace("console-system").Delete(ctx, "example-api", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	deadline = time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if len(registry.Entries()[0].Routes) == 0 {
			cancel()
			<-done
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	cancel()
	<-done
	t.Fatal("deleted ReverseProxy CR remained attached to plugin")
}

func TestDisabledPluginDoesNotLeakProxyToStandaloneRoutes(t *testing.T) {
	registry, _, _ := registryFixture(t)
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); registry.Run(ctx) }()
	waitEntries(t, registry, 1)

	pluginProxy := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": iam.Group + "/" + iam.Version,
		"kind":       "ReverseProxy",
		"metadata": map[string]any{
			"name":      "example-api",
			"namespace": "console-system",
			"annotations": map[string]any{
				helmReleaseNameAnnotation:      "example",
				helmReleaseNamespaceAnnotation: "console-system",
			},
		},
		"spec": map[string]any{
			"matcher":    map[string]any{"method": "*", "path": "/oapis/example.modelsphere.dev/v1/*"},
			"upstream":   map[string]any{"scheme": "http", "host": "example.console-system.svc", "port": int64(8080)},
			"directives": map[string]any{"authProxy": true},
		},
	}}
	if _, err := registry.client.Resource(iam.ReverseProxiesGVR).Namespace("console-system").Create(ctx, pluginProxy, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if entries := registry.Entries(); len(entries) == 1 && len(entries[0].Routes) == 1 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}

	// Disable the plugin; its Helm-annotated ReverseProxy must stay owned and not leak into StandaloneRoutes.
	obj, err := registry.client.Resource(pluginapi.Resource).Get(ctx, "modelsphere.dev--example", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	if err := unstructured.SetNestedField(obj.Object, false, "spec", "enabled"); err != nil {
		t.Fatal(err)
	}
	if _, err := registry.client.Resource(pluginapi.Resource).Update(ctx, obj, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	waitEntries(t, registry, 0)
	if standalone := registry.StandaloneRoutes(); len(standalone) != 0 {
		t.Fatalf("disabled plugin proxy leaked into StandaloneRoutes: %+v", standalone)
	}
	cancel()
	<-done
}

func TestReverseProxyWatchRetriesAfterTransientListFailure(t *testing.T) {
	registry, _, _ := registryFixture(t)
	var attempts atomic.Int32
	registry.client.(*fake.FakeDynamicClient).PrependReactor("list", "reverseproxies", func(k8stesting.Action) (bool, runtime.Object, error) {
		if attempts.Add(1) == 1 {
			return true, nil, apierrors.NewServiceUnavailable("apiserver temporarily unavailable")
		}
		return false, nil, nil
	})
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	done := make(chan struct{})
	go func() { defer close(done); registry.Run(ctx) }()
	waitEntries(t, registry, 1)

	standaloneProxy := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": iam.Group + "/" + iam.Version,
		"kind":       "ReverseProxy",
		"metadata": map[string]any{
			"name":      "recovered-api",
			"namespace": "console-system",
		},
		"spec": map[string]any{
			"matcher":    map[string]any{"method": "GET", "path": "/oapis/recovered.modelsphere.dev/v1/*"},
			"upstream":   map[string]any{"scheme": "http", "host": "recovered.console-system.svc", "port": int64(8080)},
			"directives": map[string]any{"authProxy": true},
		},
	}}
	if _, err := registry.client.Resource(iam.ReverseProxiesGVR).Namespace("console-system").Create(ctx, standaloneProxy, metav1.CreateOptions{}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if routes := registry.StandaloneRoutes(); len(routes) == 1 && routes[0].Name == "recovered-api" {
			cancel()
			<-done
			return
		}
		time.Sleep(25 * time.Millisecond)
	}
	cancel()
	<-done
	t.Fatal("ReverseProxy watch did not recover after transient list failure")
}

func TestHelmReaderQueriesOnlyDeployedSecrets(t *testing.T) {
	client := k8sfake.NewSimpleClientset()
	var selector string
	client.PrependReactor("list", "secrets", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if listAction, ok := action.(k8stesting.ListAction); ok {
			selector = listAction.GetListRestrictions().Labels.String()
		}
		return false, nil, nil
	})
	_, _ = HelmReader(client)(context.Background(), "console-system", "inference-fleets")
	for _, want := range []string{"name=inference-fleets", "owner=helm", "status=deployed"} {
		if !strings.Contains(selector, want) {
			t.Fatalf("HelmReader secret list selector %q missing %q", selector, want)
		}
	}
}
