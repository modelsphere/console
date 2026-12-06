// Package pluginregistry observes Plugin and ReverseProxy CRs without executing Helm actions.
package pluginregistry

import (
	"context"
	"fmt"
	"log/slog"
	"sort"
	"sync"
	"sync/atomic"
	"time"

	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"github.com/modelsphere/console/internal/iam"
	"helm.sh/helm/v3/pkg/release"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	apimeta "k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/dynamic/dynamicinformer"
	"k8s.io/client-go/tools/cache"
	"k8s.io/client-go/util/workqueue"
)

const (
	helmReleaseNameAnnotation      = "meta.helm.sh/release-name"
	helmReleaseNamespaceAnnotation = "meta.helm.sh/release-namespace"
	pluginOwnerLabel               = "modelsphere.dev/plugin"
)

type ReleaseReader func(context.Context, string, string) (*release.Release, error)

// Entry is an immutable registration snapshot derived from an installed Chart
// and live cluster ReverseProxy CRs owned by the plugin release.
type Entry struct {
	Plugin      pluginapi.Plugin
	ContentHash string
	Files       map[string][]byte
	Routes      []Route
}

type pluginOwnership struct {
	name             string
	releaseName      string
	releaseNamespace string
}

// Registry owns snapshots; callers must not mutate returned entries.
type Registry struct {
	client      dynamic.Interface
	read        ReleaseReader
	log         *slog.Logger
	election    *StatusElection
	writeStatus atomic.Bool

	mu      sync.RWMutex
	entries map[string]*Entry
	owners  map[string]pluginOwnership
	proxies map[string]Route
	ready   atomic.Bool
}

func (r *Registry) Ready() bool { return r.ready.Load() }

// New creates a Plugin and ReverseProxy registry. By default status writes are
// enabled for single-instance/test use; call SetStatusWriter or
// EnableStatusLeaderElection before Run to guard multi-replica status updates.
func New(client dynamic.Interface, read ReleaseReader, log *slog.Logger) *Registry {
	reg := &Registry{
		client:  client,
		read:    read,
		log:     log,
		entries: map[string]*Entry{},
		owners:  map[string]pluginOwnership{},
		proxies: map[string]Route{},
	}
	reg.writeStatus.Store(true)
	return reg
}

// SetStatusWriter enables or disables writing Plugin.status back to the cluster.
// Local development runs against a shared cluster should disable status writes
// so they do not conflict with in-cluster Console replicas.
func (r *Registry) SetStatusWriter(enabled bool) {
	r.election = nil
	r.writeStatus.Store(enabled)
}

// EnableStatusLeaderElection restricts Plugin.status writes to the single
// replica holding the Kubernetes Lease. All replicas still keep their own
// in-memory plugin and ReverseProxy snapshots.
func (r *Registry) EnableStatusLeaderElection(cfg StatusElection) {
	r.election = &cfg
	r.writeStatus.Store(false)
}

func (r *Registry) Entries() []*Entry {
	r.mu.RLock()
	defer r.mu.RUnlock()
	entries := make([]*Entry, 0, len(r.entries))
	for _, entry := range r.entries {
		cloned := *entry
		cloned.Routes = r.routesForLocked(entry)
		entries = append(entries, &cloned)
	}
	sort.Slice(entries, func(i, j int) bool { return entries[i].Plugin.Name < entries[j].Plugin.Name })
	return entries
}

// StandaloneRoutes returns live ReverseProxy CRs that are not owned by a
// registered Plugin CR, sorted deterministically by namespace/name.
// Non-plugin Helm charts (for example Swiss or platform services) still carry
// meta.helm.sh/release-* annotations, so ownership is checked against registered
// plugins rather than excluding every Helm-managed ReverseProxy.
func (r *Registry) StandaloneRoutes() []Route {
	r.mu.RLock()
	defer r.mu.RUnlock()
	keys := make([]string, 0, len(r.proxies))
	for key, proxy := range r.proxies {
		if r.isOwnedByAnyPluginLocked(proxy) {
			continue
		}
		keys = append(keys, key)
	}
	sort.Strings(keys)
	routes := make([]Route, 0, len(keys))
	for _, key := range keys {
		routes = append(routes, r.proxies[key])
	}
	return routes
}

func (r *Registry) routesForLocked(entry *Entry) []Route {
	pluginName := entry.Plugin.Name
	releaseName := entry.Plugin.Spec.Chart.ReleaseName
	if releaseName == "" {
		releaseName = pluginName
	}
	releaseNamespace := entry.Plugin.Spec.Chart.Namespace

	keys := make([]string, 0)
	for key, proxy := range r.proxies {
		if proxyOwnedBy(proxy, pluginName, releaseName, releaseNamespace) {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	routes := make([]Route, 0, len(keys))
	for _, key := range keys {
		routes = append(routes, r.proxies[key])
	}
	return routes
}

func (r *Registry) isOwnedByAnyPluginLocked(proxy Route) bool {
	if proxy.Labels[pluginOwnerLabel] != "" {
		return true
	}
	for _, owner := range r.owners {
		if proxyOwnedBy(proxy, owner.name, owner.releaseName, owner.releaseNamespace) {
			return true
		}
	}
	for _, entry := range r.entries {
		releaseName := entry.Plugin.Spec.Chart.ReleaseName
		if releaseName == "" {
			releaseName = entry.Plugin.Name
		}
		if proxyOwnedBy(proxy, entry.Plugin.Name, releaseName, entry.Plugin.Spec.Chart.Namespace) {
			return true
		}
	}
	return false
}

func proxyOwnedBy(proxy Route, pluginName, releaseName, releaseNamespace string) bool {
	if owner := proxy.Labels[pluginOwnerLabel]; owner != "" {
		return owner == pluginName
	}
	return proxy.Annotations[helmReleaseNameAnnotation] == releaseName &&
		proxy.Annotations[helmReleaseNamespaceAnnotation] == releaseNamespace
}

// Run watches Plugin and ReverseProxy CRs without executing Helm actions.
func (r *Registry) Run(ctx context.Context) {
	factory := dynamicinformer.NewDynamicSharedInformerFactory(r.client, 30*time.Second)
	pluginInformer := factory.ForResource(pluginapi.Resource).Informer()
	queue := workqueue.NewTypedRateLimitingQueue(workqueue.DefaultTypedControllerRateLimiter[string]())
	defer queue.ShutDown()

	enqueue := func(obj any) {
		key, err := cache.DeletionHandlingMetaNamespaceKeyFunc(obj)
		if err == nil {
			queue.Add(key)
		}
	}
	if _, err := pluginInformer.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    enqueue,
		UpdateFunc: func(_, obj any) { enqueue(obj) },
		DeleteFunc: enqueue,
	}); err != nil {
		r.log.Error("watch plugin registrations", "error", err)
		return
	}

	syncChecks := []cache.InformerSynced{pluginInformer.HasSynced}
	switch r.probeReverseProxyCRD(ctx) {
	case crdAvailable:
		if synced := r.attachReverseProxyInformer(factory); synced != nil {
			syncChecks = append(syncChecks, synced)
		}
	case crdTransientError:
		go r.watchReverseProxiesWithRetry(ctx)
	}

	factory.Start(ctx.Done())
	if !cache.WaitForCacheSync(ctx.Done(), syncChecks...) {
		return
	}
	for _, key := range pluginInformer.GetStore().ListKeys() {
		if err := r.reconcile(ctx, key, pluginInformer.GetStore()); err != nil {
			r.log.Error("read initial plugin registration", "plugin", key, "error", err)
		}
	}
	r.ready.Store(true)

	if r.election != nil {
		go r.runStatusElection(ctx, func() {
			for _, key := range pluginInformer.GetStore().ListKeys() {
				queue.Add(key)
			}
		})
	}

	go func() { <-ctx.Done(); queue.ShutDown() }()
	for {
		key, shutdown := queue.Get()
		if shutdown {
			return
		}
		err := r.reconcile(ctx, key, pluginInformer.GetStore())
		if err != nil {
			if apierrors.IsConflict(err) {
				r.log.Debug("requeue plugin status conflict", "plugin", key, "error", err)
			} else {
				r.log.Error("observe plugin registration", "plugin", key, "error", err)
			}
			queue.AddRateLimited(key)
		} else {
			queue.Forget(key)
		}
		queue.Done(key)
	}
}

type crdProbeResult int

const (
	crdAvailable crdProbeResult = iota
	crdMissing
	crdTransientError
)

func (r *Registry) probeReverseProxyCRD(ctx context.Context) crdProbeResult {
	_, err := r.client.Resource(iam.ReverseProxiesGVR).List(ctx, metav1.ListOptions{Limit: 1})
	if err == nil {
		return crdAvailable
	}
	if apierrors.IsNotFound(err) || apimeta.IsNoMatchError(err) {
		r.log.Warn("reverseproxy watch disabled: ReverseProxy CRD not installed", "error", err)
		return crdMissing
	}
	r.log.Warn("reverseproxy probe failed transiently; retrying in background", "error", err)
	return crdTransientError
}

func (r *Registry) attachReverseProxyInformer(factory dynamicinformer.DynamicSharedInformerFactory) cache.InformerSynced {
	proxyInformer := factory.ForResource(iam.ReverseProxiesGVR).Informer()
	if _, err := proxyInformer.AddEventHandler(cache.ResourceEventHandlerFuncs{
		AddFunc:    func(obj any) { r.upsertProxy(obj) },
		UpdateFunc: func(_, obj any) { r.upsertProxy(obj) },
		DeleteFunc: func(obj any) { r.deleteProxy(obj) },
	}); err != nil {
		r.log.Error("watch reverse proxies", "error", err)
		return nil
	}
	return proxyInformer.HasSynced
}

func (r *Registry) watchReverseProxiesWithRetry(ctx context.Context) {
	backoff := 200 * time.Millisecond
	const maxBackoff = 30 * time.Second
	for {
		timer := time.NewTimer(backoff)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
		switch r.probeReverseProxyCRD(ctx) {
		case crdAvailable:
			factory := dynamicinformer.NewDynamicSharedInformerFactory(r.client, 30*time.Second)
			if r.attachReverseProxyInformer(factory) != nil {
				factory.Start(ctx.Done())
			}
			return
		case crdMissing:
			return
		case crdTransientError:
			backoff *= 2
			if backoff > maxBackoff {
				backoff = maxBackoff
			}
		}
	}
}

func (r *Registry) upsertProxy(obj any) {
	if deleted, ok := obj.(cache.DeletedFinalStateUnknown); ok {
		obj = deleted.Obj
	}
	key, err := cache.MetaNamespaceKeyFunc(obj)
	if err != nil {
		return
	}
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(obj)
	if err != nil {
		return
	}
	var proxy Route
	if err := runtime.DefaultUnstructuredConverter.FromUnstructured(raw, &proxy); err != nil {
		r.log.Warn("ignore malformed ReverseProxy CR", "proxy", key, "error", err)
		r.deleteProxyKey(key)
		return
	}
	if !proxy.DeletionTimestamp.IsZero() {
		r.deleteProxyKey(key)
		return
	}
	if err := ValidateReverseProxy(proxy); err != nil {
		r.log.Warn("reject unsafe ReverseProxy CR", "proxy", key, "error", err)
		r.deleteProxyKey(key)
		return
	}
	r.mu.Lock()
	r.proxies[key] = proxy
	r.mu.Unlock()
}

func (r *Registry) deleteProxy(obj any) {
	key, err := cache.DeletionHandlingMetaNamespaceKeyFunc(obj)
	if err != nil {
		return
	}
	r.deleteProxyKey(key)
}

func (r *Registry) deleteProxyKey(key string) {
	r.mu.Lock()
	delete(r.proxies, key)
	r.mu.Unlock()
}

func (r *Registry) reconcile(ctx context.Context, key string, store cache.Store) error {
	obj, exists, err := store.GetByKey(key)
	if err != nil {
		return err
	}
	if !exists {
		r.removeAll(key)
		return nil
	}
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(obj)
	if err != nil {
		return err
	}
	var plugin pluginapi.Plugin
	if err := runtime.DefaultUnstructuredConverter.FromUnstructured(raw, &plugin); err != nil {
		return err
	}
	r.setOwner(key, &plugin)
	if !plugin.Spec.Enabled || !plugin.DeletionTimestamp.IsZero() {
		r.remove(key)
		return nil
	}
	entry, err := r.load(ctx, &plugin)
	if err != nil {
		r.remove(key)
		return r.report(ctx, &plugin, nil, err)
	}
	r.mu.Lock()
	r.entries[key] = entry
	r.mu.Unlock()
	return r.report(ctx, &plugin, entry, nil)
}

func (r *Registry) setOwner(key string, plugin *pluginapi.Plugin) {
	releaseName := plugin.Spec.Chart.ReleaseName
	if releaseName == "" {
		releaseName = plugin.Name
	}
	r.mu.Lock()
	r.owners[key] = pluginOwnership{
		name:             plugin.Name,
		releaseName:      releaseName,
		releaseNamespace: plugin.Spec.Chart.Namespace,
	}
	r.mu.Unlock()
}

func (r *Registry) remove(key string) { r.mu.Lock(); delete(r.entries, key); r.mu.Unlock() }

func (r *Registry) removeAll(key string) {
	r.mu.Lock()
	delete(r.entries, key)
	delete(r.owners, key)
	r.mu.Unlock()
}

func (r *Registry) report(ctx context.Context, plugin *pluginapi.Plugin, entry *Entry, cause error) error {
	if !r.writeStatus.Load() {
		return cause
	}
	status := plugin.Status
	status.ObservedGeneration = plugin.Generation
	status.Phase = pluginapi.PluginPhaseDegraded
	if cause != nil {
		status.Message = cause.Error()
		status.FrontendStatus = &pluginapi.FrontendStatus{Distributed: false}
	} else {
		status = entry.Plugin.Status
	}
	if statusEqual(plugin.Status, status) {
		return cause
	}
	raw, err := runtime.DefaultUnstructuredConverter.ToUnstructured(plugin)
	if err != nil {
		return err
	}
	converted, err := runtime.DefaultUnstructuredConverter.ToUnstructured(&status)
	if err != nil {
		return err
	}
	raw["status"] = converted
	_, err = r.client.Resource(pluginapi.Resource).UpdateStatus(ctx, &unstructured.Unstructured{Object: raw}, metav1.UpdateOptions{})
	if err != nil {
		if apierrors.IsConflict(err) {
			return err
		}
		return fmt.Errorf("write plugin status: %w", err)
	}
	return cause
}

func statusEqual(a, b pluginapi.PluginStatus) bool {
	if a.ObservedGeneration != b.ObservedGeneration ||
		a.Phase != b.Phase ||
		a.Message != b.Message ||
		a.ReleaseName != b.ReleaseName ||
		a.ReleaseVersion != b.ReleaseVersion {
		return false
	}
	af, bf := a.FrontendStatus, b.FrontendStatus
	if (af == nil) != (bf == nil) {
		return false
	}
	if af != nil && (af.Distributed != bf.Distributed || af.EntryURL != bf.EntryURL) {
		return false
	}
	return true
}
