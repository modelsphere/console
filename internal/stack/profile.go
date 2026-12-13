package stack

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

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
	BOMVersion string                       `yaml:"bomVersion,omitempty"`
	Namespace  string                       `yaml:"namespace,omitempty"`
	Preset     string                       `yaml:"preset,omitempty"`
	Mirror     string                       `yaml:"mirror,omitempty"`
	ChartRepo  string                       `yaml:"chartRepo,omitempty"`
	Registry   string                       `yaml:"registry,omitempty"`
	OfflineDir string                       `yaml:"offlineDir,omitempty"`
	Storage    StorageSpec                  `yaml:"storage,omitempty"`
	Extensions map[string]ExtensionOverride `yaml:"extensions,omitempty"`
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

// PlanOptions controls how a StackProfile / CLI flags resolve against a BOM.
type PlanOptions struct {
	Profile    string
	Mirror     string
	ChartRepo  string
	Registry   string
	OfflineDir string
	Namespace  string
	Site       *SiteConfig
}

// InstallPlan is the deterministic, topologically ordered deployment plan.
type InstallPlan struct {
	BOMVersion string
	Profile    string
	Mirror     string
	ChartRepo  string
	Registry   string
	OfflineDir string
	Namespace  string
	Steps      []InstallStep
}

// InstallStep is one resolved Helm release (and optional Plugin CR for L2 extensions).
type InstallStep struct {
	Component   Component
	ReleaseName string
	Namespace   string
	ChartRef    string
	Repository  string
	Version     string
	Values      map[string]any
	PluginCR    *pluginapi.Plugin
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

// ResolvePlan merges BOM defaults, profile selection, site.yaml overrides, and CLI flags.
func ResolvePlan(bom *BOM, opts PlanOptions) (*InstallPlan, error) {
	if bom == nil {
		return nil, fmt.Errorf("BOM is required")
	}
	var site SiteSpec
	if opts.Site != nil {
		site = opts.Site.Spec
	}

	profile := firstNonEmpty(opts.Profile, site.Preset, "standard")
	baseNames, ok := bom.Profiles[profile]
	if !ok {
		valid := make([]string, 0, len(bom.Profiles))
		for k := range bom.Profiles {
			valid = append(valid, k)
		}
		sort.Strings(valid)
		return nil, fmt.Errorf("unknown profile %q (available: %s)", profile, strings.Join(valid, ", "))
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
	namespace := firstNonEmpty(opts.Namespace, site.Namespace, bom.DefaultNamespace, DefaultNamespace)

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

	steps := make([]InstallStep, 0, len(ordered))
	for _, name := range ordered {
		comp := byName[name]
		ov := site.Extensions[name]
		ver := firstNonEmpty(ov.Version, comp.Version)
		ns := firstNonEmpty(ov.Namespace, comp.Namespace, namespace)
		repo, chartRef, err := resolveChartLocation(comp, ver, mirror, chartRepo, offlineDir)
		if err != nil {
			return nil, err
		}
		mergedVals := mergeValues(comp.DefaultValues, ov.Values)
		if registry != "" {
			if mergedVals == nil {
				mergedVals = map[string]any{}
			}
			if _, hasGlobal := mergedVals["global"]; !hasGlobal {
				mergedVals["global"] = map[string]any{"imageRegistry": registry}
			}
		}

		step := InstallStep{
			Component:   comp,
			ReleaseName: comp.Name,
			Namespace:   ns,
			ChartRef:    chartRef,
			Repository:  repo,
			Version:     ver,
			Values:      mergedVals,
		}
		if !comp.Core {
			cr, err := buildPluginCR(step)
			if err != nil {
				return nil, err
			}
			step.PluginCR = cr
		}
		steps = append(steps, step)
	}

	return &InstallPlan{
		BOMVersion: bom.BOMVersion,
		Profile:    profile,
		Mirror:     mirrorName,
		ChartRepo:  chartRepo,
		Registry:   registry,
		OfflineDir: offlineDir,
		Namespace:  namespace,
		Steps:      steps,
	}, nil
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
		out[k] = v
	}
	for k, v := range override {
		if existingMap, ok1 := out[k].(map[string]any); ok1 {
			if overrideMap, ok2 := v.(map[string]any); ok2 {
				out[k] = mergeValues(existingMap, overrideMap)
				continue
			}
		}
		out[k] = v
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, v := range values {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}
