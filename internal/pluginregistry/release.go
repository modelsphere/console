package pluginregistry

import (
	"context"
	"crypto/sha256"
	"fmt"
	"sort"
	"strings"

	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"github.com/modelsphere/console/internal/config"
	"helm.sh/helm/v3/pkg/release"
	"helm.sh/helm/v3/pkg/storage"
	"helm.sh/helm/v3/pkg/storage/driver"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	typedcore "k8s.io/client-go/kubernetes/typed/core/v1"
)

type contextSecrets struct {
	typedcore.SecretInterface
	ctx context.Context
}

func (s contextSecrets) List(_ context.Context, options metav1.ListOptions) (*corev1.SecretList, error) {
	return s.SecretInterface.List(s.ctx, options)
}

// HelmReader uses Helm's standard Secret driver; no install or upgrade APIs.
// Query only status=deployed so Console fetches a single active release Secret
// instead of downloading every superseded historical revision on each reconcile.
func HelmReader(client kubernetes.Interface) ReleaseReader {
	return func(ctx context.Context, namespace, name string) (*release.Release, error) {
		secrets := contextSecrets{SecretInterface: client.CoreV1().Secrets(namespace), ctx: ctx}
		return storage.Init(driver.NewSecrets(secrets)).Deployed(name)
	}
}

func (r *Registry) load(ctx context.Context, plugin *pluginapi.Plugin) (*Entry, error) {
	identity, valid := pluginapi.ParsePluginResourceName(plugin.Name)
	if !valid {
		return nil, fmt.Errorf("invalid ModelSphere plugin identity")
	}
	if plugin.Spec.Scope != "" && plugin.Spec.Scope != "platform" {
		return nil, fmt.Errorf("workspace-scoped registrations are not supported by this Console")
	}
	if plugin.Spec.Type != pluginapi.PluginTypeHelm {
		return nil, fmt.Errorf("only installed Helm registrations are supported")
	}
	name := plugin.Spec.Chart.ReleaseName
	if name == "" {
		name = plugin.Name
	}
	if plugin.Spec.Chart.Namespace == "" {
		return nil, fmt.Errorf("spec.chart.namespace is required")
	}
	installed, err := r.read(ctx, plugin.Spec.Chart.Namespace, name)
	if err != nil {
		return nil, fmt.Errorf("read installed plugin release: %w", err)
	}
	if installed.Info == nil || installed.Info.Status != release.StatusDeployed || installed.Chart == nil {
		return nil, fmt.Errorf("plugin release is not deployed")
	}
	if installed.Chart.Metadata.Name != plugin.Spec.Chart.Name || (plugin.Spec.Version != "" && installed.Chart.Metadata.Version != plugin.Spec.Version) {
		return nil, fmt.Errorf("installed Chart does not match registration")
	}

	entry := &Entry{Plugin: *plugin.DeepCopy(), Files: map[string][]byte{}}
	var metaBytes []byte
	for _, file := range installed.Chart.Files {
		if file.Name == "plugin.yaml" {
			metaBytes = file.Data
		}
		if strings.HasPrefix(file.Name, "frontend/") && file.Name != "frontend/" {
			asset := strings.TrimPrefix(file.Name, "frontend/")
			if !config.ValidPluginAsset(asset) {
				return nil, fmt.Errorf("invalid frontend asset %q", asset)
			}
			entry.Files[asset] = file.Data
		}
	}
	if len(metaBytes) == 0 {
		return nil, fmt.Errorf("plugin.yaml is missing from installed Chart")
	}
	meta, err := ParsePluginMeta(metaBytes)
	if err != nil {
		return nil, fmt.Errorf("parse Global plugin metadata: %w", err)
	}
	if meta.Group != identity.Group || meta.Name != identity.Name {
		return nil, fmt.Errorf("Chart plugin metadata does not match registration identity")
	}
	const defaultFrontendEntry = "index.umd.js"
	var frontendStatus *pluginapi.FrontendStatus
	if meta.Frontend != nil {
		if meta.Frontend.Type != "component" || meta.Frontend.Runtime != "remote" || !config.ValidPluginAsset(meta.Frontend.Entry) {
			return nil, fmt.Errorf("plugin requires a remote component frontend")
		}
		if len(entry.Files[meta.Frontend.Entry]) == 0 {
			return nil, fmt.Errorf("frontend entry missing from installed Chart")
		}
		entry.ContentHash = computeFrontendHash(entry.Files)
		entryURL := fmt.Sprintf("/plugins/%s/%s/%s/%s/%s", meta.Group, meta.APIVersion, meta.Name, entry.ContentHash, meta.Frontend.Entry)
		frontendStatus = &pluginapi.FrontendStatus{Distributed: true, EntryURL: entryURL}
	} else if len(entry.Files) > 0 {
		if len(entry.Files[defaultFrontendEntry]) == 0 {
			return nil, fmt.Errorf("frontend entry missing from installed Chart")
		}
		meta.Frontend = &pluginapi.FrontendConfig{
			Type:    "component",
			Runtime: "remote",
			Entry:   defaultFrontendEntry,
		}
		entry.ContentHash = computeFrontendHash(entry.Files)
		entryURL := fmt.Sprintf("/plugins/%s/%s/%s/%s/%s", meta.Group, meta.APIVersion, meta.Name, entry.ContentHash, defaultFrontendEntry)
		frontendStatus = &pluginapi.FrontendStatus{Distributed: true, EntryURL: entryURL}
	}

	entry.Plugin.Status = pluginapi.PluginStatus{
		Phase:              pluginapi.PluginPhaseInstalled,
		ObservedGeneration: plugin.Generation,
		ReleaseName:        installed.Name,
		ReleaseVersion:     installed.Version,
		PluginMeta:         meta,
		FrontendStatus:     frontendStatus,
	}
	return entry, nil
}

// computeFrontendHash produces a deterministic sha256-<hex> content digest over
// all frontend/ files for content-addressed, immutable bundle URLs.
func computeFrontendHash(files map[string][]byte) string {
	names := make([]string, 0, len(files))
	for name := range files {
		names = append(names, name)
	}
	sort.Strings(names)
	h := sha256.New()
	for _, name := range names {
		data := files[name]
		fmt.Fprintf(h, "%d:%s:%d:", len(name), name, len(data))
		_, _ = h.Write(data)
	}
	return "sha256-" + fmt.Sprintf("%x", h.Sum(nil))
}
