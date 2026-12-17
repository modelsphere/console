package stack

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/Masterminds/semver/v3"
	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"gopkg.in/yaml.v3"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
)

// SiteConfig is the user-supplied external configuration file (-f site.yaml)
// replacing direct edits to git-tracked helmfile definitions.
type SiteConfig struct {
	APIVersion string   `yaml:"apiVersion,omitempty"`
	Kind       string   `yaml:"kind,omitempty"`
	Spec       SiteSpec `yaml:"spec"`
}

type SiteSpec struct {
	BOMVersion         string                       `yaml:"bomVersion,omitempty"`
	Namespace          string                       `yaml:"namespace,omitempty"`
	InferenceNamespace string                       `yaml:"inferenceNamespace,omitempty"`
	Mirror             string                       `yaml:"mirror,omitempty"`
	ChartRepo          string                       `yaml:"chartRepo,omitempty"`
	Registry           string                       `yaml:"registry,omitempty"`
	SeedImage          string                       `yaml:"seedImage,omitempty"`
	OfflineDir         string                       `yaml:"offlineDir,omitempty"`
	NodePort           int                          `yaml:"nodePort,omitempty"`
	Storage            StorageSpec                  `yaml:"storage,omitempty"`
	Extensions         map[string]ExtensionOverride `yaml:"extensions,omitempty"`
}

type StorageSpec struct {
	AutoDetect bool   `yaml:"autoDetect,omitempty"`
	ClassName  string `yaml:"className,omitempty"`
}

type ExtensionOverride struct {
	Enabled   *bool          `yaml:"enabled,omitempty"`
	Version   string         `yaml:"version,omitempty"`
	Namespace string         `yaml:"namespace,omitempty"`
	Values    map[string]any `yaml:"values,omitempty"`
}

// ClusterEnv carries auto-detected cluster characteristics so fresh installs
// adapt cleanly to single-node / storage-less environments without manual flags.
type ClusterEnv struct {
	Detected          bool
	SingleNode        bool
	HasStorageClass   bool
	NodePort          int
	SkipPasswordReset bool
}

// PlanOptions controls how site configuration and CLI flags resolve against a BOM.
type PlanOptions struct {
	Mirror             string
	ChartRepo          string
	Registry           string
	SeedImage          string
	OfflineDir         string
	Namespace          string
	InferenceNamespace string
	// Versions holds explicit overrides parsed from modelsphere's environments/default.yaml (`versions:`).
	Versions map[string]string
	// ChartVersions holds versions discovered dynamically from ChartMuseum, Helm repo index.yaml, or an offline bundle.
	ChartVersions map[string]string
	// DeferVersionResolution allows empty versions only when an async worker will
	// wait for in-cluster ChartMuseum and resolve concrete versions before installing.
	DeferVersionResolution bool
	Cluster                ClusterEnv
	Site                   *SiteConfig
}

// InstallPlan is the deterministic, topologically ordered deployment plan.
type InstallPlan struct {
	BOMVersion         string
	Mirror             string
	ChartRepo          string
	Registry           string
	SeedImage          string
	OfflineDir         string
	Namespace          string
	InferenceNamespace string
	Steps              []InstallStep
}

// InstallStep is one resolved Helm release (and optional Plugin CR for L2 extensions).
type InstallStep struct {
	Component     Component
	ReleaseName   string
	Namespace     string
	ChartRef      string
	Repository    string
	Version       string
	Values        map[string]any
	PluginCR      *pluginapi.Plugin
	SelfRegisters bool
}

// LoadSiteConfig reads a StackProfile / site.yaml file.
func LoadSiteConfig(path string) (*SiteConfig, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read site config %s: %w", path, err)
	}
	var cfg SiteConfig
	if err := yaml.Unmarshal(data, &cfg); err != nil {
		return nil, fmt.Errorf("parse site config %s: %w", path, err)
	}
	return &cfg, nil
}

// ResolvePlan merges BOM defaults, site.yaml overrides, and CLI flags into the full open-source stack plan.
func ResolvePlan(bom *BOM, opts PlanOptions) (*InstallPlan, error) {
	if bom == nil {
		return nil, fmt.Errorf("BOM is required")
	}
	var site SiteSpec
	if opts.Site != nil {
		site = opts.Site.Spec
	}

	baseNames := bom.DefaultStack
	if len(baseNames) == 0 {
		return nil, fmt.Errorf("BOM defaultStack is empty")
	}

	mirrorName := firstNonEmpty(opts.Mirror, site.Mirror)
	var mirror MirrorConfig
	if mirrorName != "" && mirrorName != "airgap" {
		m, exists := bom.Mirrors[mirrorName]
		if !exists {
			return nil, fmt.Errorf("unknown mirror %q", mirrorName)
		}
		mirror = m
	}

	offlineDir := firstNonEmpty(opts.OfflineDir, site.OfflineDir)
	chartRepo := firstNonEmpty(opts.ChartRepo, site.ChartRepo)
	registry := firstNonEmpty(opts.Registry, site.Registry, mirror.Registry)
	seedImage := firstNonEmpty(opts.SeedImage, site.SeedImage, mirror.SeedImage)
	if seedImage == "" && registry != "" && bom.BOMVersion != "" && bom.BOMVersion != "dynamic" {
		seedImage = strings.TrimRight(registry, "/") + "/modelsphere-charts:" + bom.BOMVersion
	}
	if seedImage == "" {
		if globalMirror, ok := bom.Mirrors["global"]; ok && globalMirror.SeedImage != "" {
			seedImage = globalMirror.SeedImage
		}
	}
	namespace := firstNonEmpty(opts.Namespace, site.Namespace, bom.DefaultNamespace, DefaultNamespace)
	inferenceNS := firstNonEmpty(opts.InferenceNamespace, site.InferenceNamespace, DefaultInferenceNamespace)

	byName := bom.ComponentMap()
	selected := make(map[string]bool, len(baseNames))
	for _, name := range baseNames {
		selected[name] = true
	}
	for name, ov := range site.Extensions {
		if _, exists := byName[name]; !exists {
			return nil, fmt.Errorf("site config references unknown extension %q", name)
		}
		if ov.Enabled != nil {
			selected[name] = *ov.Enabled
		}
	}

	// Pull in transitive dependencies of enabled components unless explicitly disabled.
	queue := make([]string, 0, len(selected))
	for name, on := range selected {
		if on {
			queue = append(queue, name)
		}
	}
	sort.Strings(queue)
	for len(queue) > 0 {
		cur := queue[0]
		queue = queue[1:]
		for _, dep := range byName[cur].DependsOn {
			if ov, hasOv := site.Extensions[dep]; hasOv && ov.Enabled != nil && !*ov.Enabled {
				return nil, fmt.Errorf("component %q requires %q, which is explicitly disabled", cur, dep)
			}
			if !selected[dep] {
				selected[dep] = true
				queue = append(queue, dep)
			}
		}
	}

	activeNames := make([]string, 0, len(selected))
	for name, on := range selected {
		if on {
			activeNames = append(activeNames, name)
		}
	}
	ordered, err := topoSort(byName, activeNames)
	if err != nil {
		return nil, err
	}

	nodePort := opts.Cluster.NodePort
	if nodePort == 0 && site.NodePort > 0 {
		nodePort = site.NodePort
	}

	hasSwiss := selected["swiss"]
	steps := make([]InstallStep, 0, len(ordered))
	for _, name := range ordered {
		comp := byName[name]
		ov := site.Extensions[name]
		ver := firstNonEmpty(
			ov.Version,
			LookupVersion(comp, opts.Versions),
			comp.Version,
			opts.ChartVersions[comp.Chart],
		)
		if ver == "" {
			if !opts.DeferVersionResolution {
				return nil, fmt.Errorf("component %q (%s) has no version: specify --versions <modelsphere/environments/default.yaml>, --chart-repo <chartmuseum>, --offline <dir>, or --bom <file>", comp.Name, comp.Chart)
			}
		} else if _, err := semver.StrictNewVersion(ver); err != nil {
			return nil, fmt.Errorf("component %q version %q is not strict SemVer: %w", comp.Name, ver, err)
		}
		ns := firstNonEmpty(ov.Namespace, comp.Namespace, namespace)
		repo, chartRef, err := resolveChartLocation(comp, ver, mirror, chartRepo, offlineDir)
		if err != nil {
			return nil, err
		}

		// Layer values: BOM defaults -> adaptive runtime defaults -> registry mappings -> explicit site overrides.
		offlineSwissChartMuseum := hasSwiss && offlineDir != "" && chartRepo == "" && seedImage == ""
		adaptive := adaptiveComponentValues(comp, ns, inferenceNS, seedImage, hasSwiss, offlineSwissChartMuseum, nodePort, opts.Cluster)
		regVals := registryValues(comp, registry)
		mergedVals := mergeValues(comp.DefaultValues, adaptive)
		mergedVals = mergeValues(mergedVals, regVals)
		mergedVals = mergeValues(mergedVals, ov.Values)

		step := InstallStep{
			Component:     comp,
			ReleaseName:   comp.Name,
			Namespace:     ns,
			ChartRef:      chartRef,
			Repository:    repo,
			Version:       ver,
			Values:        mergedVals,
			SelfRegisters: comp.SelfRegisters,
		}
		if comp.Plugin {
			cr, err := buildPluginCR(step)
			if err != nil {
				return nil, err
			}
			step.PluginCR = cr
		}
		steps = append(steps, step)
	}

	return &InstallPlan{
		BOMVersion:         bom.BOMVersion,
		Mirror:             mirrorName,
		ChartRepo:          chartRepo,
		Registry:           registry,
		SeedImage:          seedImage,
		OfflineDir:         offlineDir,
		Namespace:          namespace,
		InferenceNamespace: inferenceNS,
		Steps:              steps,
	}, nil
}

func adaptiveComponentValues(comp Component, ns, inferenceNS, seedImage string, hasSwiss, offlineSwissChartMuseum bool, nodePort int, env ClusterEnv) map[string]any {
	vals := map[string]any{}
	switch comp.Name {
	case "console":
		vals["stackManager"] = map[string]any{"enabled": true}
		cm := map[string]any{"enabled": true}
		if seedImage != "" {
			cm["seedImage"] = seedImage
		}
		// Offline bundle installs without seedImage upload charts into built-in
		// ChartMuseum after bootstrap, where swissd reads them anonymously.
		if offlineSwissChartMuseum {
			cm["auth"] = map[string]any{"anonymousGet": true}
		}
		if env.Detected && !env.HasStorageClass {
			cm["persistence"] = map[string]any{"enabled": false}
		}
		vals["chartmuseum"] = cm
		vals["platform"] = map[string]any{"inferenceNamespaces": []string{inferenceNS}}
		if nodePort > 0 {
			vals["service"] = map[string]any{"type": "NodePort", "nodePort": nodePort}
		}
		if env.Detected && env.SingleNode {
			vals["replicaCount"] = 1
		}
		if env.SkipPasswordReset {
			vals["admin"] = map[string]any{"requirePasswordReset": false}
		}
		if hasSwiss {
			vals["externalSwiss"] = map[string]any{
				"url":          fmt.Sprintf("http://swissd.%s.svc:80/api", ns),
				"profile":      fmt.Sprintf("%s/swissd-profile", ns),
				"reverseProxy": map[string]any{"enabled": true},
				"proxyKey": map[string]any{
					"secretName": "swissd-auth",
					"key":        "proxyKey",
				},
			}
		}
	case "swiss":
		vals["rbac"] = map[string]any{
			"scope":      "namespaced",
			"namespaces": []string{inferenceNS},
		}
		if env.Detected && !env.HasStorageClass {
			vals["persistence"] = map[string]any{"enabled": false}
		}
	case "openresty":
		if env.Detected && env.SingleNode {
			vals["replicas"] = 1
			vals["podDisruptionBudget"] = map[string]any{"enabled": false}
		}
	case "autoconfig":
		if env.Detected && env.SingleNode {
			vals["replicas"] = 1
		}
	case "inference-fleets":
		vals["inferenceFleets"] = map[string]any{"namespace": inferenceNS}
		if hasSwiss {
			vals["swiss"] = map[string]any{
				"endpoint":  fmt.Sprintf("http://swissd.%s.svc:80/api", ns),
				"apiKeyRef": "swissd-auth",
				"apiKeyKey": "proxyKey",
			}
		}
	}
	if len(vals) == 0 {
		return nil
	}
	return vals
}

func registryValues(comp Component, registry string) map[string]any {
	if registry == "" {
		return nil
	}
	prefix := strings.TrimRight(registry, "/")
	vals := map[string]any{}
	for _, m := range comp.ImageMappings {
		if m.CombinedPath != "" && m.Image != "" {
			ref := prefix + "/" + m.Image
			if m.Tag != "" {
				ref += ":" + m.Tag
			}
			setNestedValue(vals, m.CombinedPath, ref)
			continue
		}
		if m.RepoPath != "" && m.Image != "" {
			setNestedValue(vals, m.RepoPath, prefix+"/"+m.Image)
		}
		if m.TagPath != "" && m.Tag != "" {
			setNestedValue(vals, m.TagPath, m.Tag)
		}
	}
	if len(vals) == 0 {
		return map[string]any{"global": map[string]any{"imageRegistry": prefix}}
	}
	return vals
}

func setNestedValue(root map[string]any, dottedPath string, value any) {
	parts := strings.Split(dottedPath, ".")
	cur := root
	for i := 0; i < len(parts)-1; i++ {
		k := parts[i]
		next, ok := cur[k].(map[string]any)
		if !ok {
			next = map[string]any{}
			cur[k] = next
		}
		cur = next
	}
	cur[parts[len(parts)-1]] = value
}

func resolveChartLocation(comp Component, version string, mirror MirrorConfig, chartRepo, offlineDir string) (string, string, error) {
	if offlineDir != "" {
		tgz := filepath.Join(offlineDir, "charts", fmt.Sprintf("%s-%s.tgz", comp.Chart, version))
		if _, err := os.Stat(tgz); err != nil {
			return "", "", fmt.Errorf("offline chart archive missing for %s: %s (%w)", comp.Name, tgz, err)
		}
		return "", tgz, nil
	}
	// Unified ChartMuseum / HTTP or OCI chart repository overrides per-component upstream sources.
	if chartRepo != "" {
		if strings.HasPrefix(chartRepo, "oci://") {
			return chartRepo, strings.TrimRight(chartRepo, "/") + "/" + comp.Chart, nil
		}
		return strings.TrimRight(chartRepo, "/"), comp.Chart, nil
	}
	repo := comp.Repository
	if strings.HasPrefix(repo, "oci://") {
		if mirror.OCIRepo != "" {
			repo = mirror.OCIRepo
		}
		return repo, strings.TrimRight(repo, "/") + "/" + comp.Chart, nil
	}
	if mirror.ChartRepo != "" {
		repo = mirror.ChartRepo
	}
	return repo, comp.Chart, nil
}

func buildPluginCR(step InstallStep) (*pluginapi.Plugin, error) {
	id := pluginapi.PluginIdentity{Group: step.Component.Group, Name: step.Component.Name}
	resName, err := id.ResourceName()
	if err != nil {
		return nil, fmt.Errorf("encode plugin identity %s: %w", id.String(), err)
	}
	var rawVals *runtime.RawExtension
	if len(step.Values) > 0 {
		data, err := json.Marshal(step.Values)
		if err != nil {
			return nil, fmt.Errorf("encode values for %s: %w", step.Component.Name, err)
		}
		rawVals = &runtime.RawExtension{Raw: data}
	}
	return &pluginapi.Plugin{
		TypeMeta: metav1.TypeMeta{
			APIVersion: pluginapi.GroupVersion.String(),
			Kind:       "Plugin",
		},
		ObjectMeta: metav1.ObjectMeta{
			Name: resName,
		},
		Spec: pluginapi.PluginSpec{
			Type:    pluginapi.PluginTypeHelm,
			Scope:   "platform",
			Enabled: true,
			Version: step.Version,
			Chart: pluginapi.ChartConfig{
				Name:        step.Component.Chart,
				Namespace:   step.Namespace,
				ReleaseName: step.ReleaseName,
				Repository:  step.Repository,
			},
			Values: rawVals,
		},
	}, nil
}

func topoSort(byName map[string]Component, names []string) ([]string, error) {
	allowed := make(map[string]bool, len(names))
	for _, n := range names {
		allowed[n] = true
	}
	inDegree := make(map[string]int, len(names))
	dependents := make(map[string][]string, len(names))
	for _, n := range names {
		inDegree[n] = 0
	}
	for _, n := range names {
		for _, dep := range byName[n].DependsOn {
			if !allowed[dep] {
				continue
			}
			inDegree[n]++
			dependents[dep] = append(dependents[dep], n)
		}
	}
	ready := make([]string, 0, len(names))
	for n, deg := range inDegree {
		if deg == 0 {
			ready = append(ready, n)
		}
	}
	sort.Strings(ready)

	result := make([]string, 0, len(names))
	for len(ready) > 0 {
		cur := ready[0]
		ready = ready[1:]
		result = append(result, cur)
		nexts := dependents[cur]
		sort.Strings(nexts)
		for _, nxt := range nexts {
			inDegree[nxt]--
			if inDegree[nxt] == 0 {
				ready = append(ready, nxt)
				sort.Strings(ready)
			}
		}
	}
	if len(result) != len(names) {
		return nil, fmt.Errorf("cyclic component dependency detected in BOM")
	}
	return result, nil
}

func mergeValues(base, override map[string]any) map[string]any {
	if len(base) == 0 && len(override) == 0 {
		return nil
	}
	out := make(map[string]any, len(base)+len(override))
	for k, v := range base {
		out[k] = cloneValue(v)
	}
	for k, v := range override {
		if existingMap, ok := out[k].(map[string]any); ok {
			if overrideMap, ok2 := v.(map[string]any); ok2 {
				out[k] = mergeValues(existingMap, overrideMap)
				continue
			}
		}
		out[k] = cloneValue(v)
	}
	return out
}

func cloneValue(v any) any {
	if m, ok := v.(map[string]any); ok {
		return mergeValues(m, nil)
	}
	if s, ok := v.([]any); ok {
		cp := make([]any, len(s))
		for i, item := range s {
			cp[i] = cloneValue(item)
		}
		return cp
	}
	return v
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
