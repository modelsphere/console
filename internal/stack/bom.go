package stack

import (
	"context"
	_ "embed"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/Masterminds/semver/v3"
	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"gopkg.in/yaml.v3"
)

// DefaultNamespace is the unified default namespace for ModelSphere L1/L2 components.
const DefaultNamespace = "modelsphere-system"

// DefaultInferenceNamespace is the default namespace where model workloads are deployed.
const DefaultInferenceNamespace = "llm-route"

//go:embed default-bom.yaml
var defaultBOMData []byte

// BOM defines a tested, version-locked set of first-party ModelSphere components.
type BOM struct {
	APIVersion       string                  `yaml:"apiVersion"`
	BOMVersion       string                  `yaml:"bomVersion"`
	DefaultNamespace string                  `yaml:"defaultNamespace"`
	Mirrors          map[string]MirrorConfig `yaml:"mirrors,omitempty"`
	DefaultStack     []string                `yaml:"defaultStack"`
	Components       []Component             `yaml:"components"`
}

// MirrorConfig defines mirror repository overrides for a region or environment.
type MirrorConfig struct {
	ChartRepo string `yaml:"chartRepo,omitempty"`
	OCIRepo   string `yaml:"ociRepo,omitempty"`
	Registry  string `yaml:"registry,omitempty"`
	SeedImage string `yaml:"seedImage,omitempty"`
}

// ImageMapping maps a mirror/custom registry prefix onto a component chart's actual values keys.
type ImageMapping struct {
	RepoPath     string `yaml:"repoPath,omitempty"`
	TagPath      string `yaml:"tagPath,omitempty"`
	CombinedPath string `yaml:"combinedPath,omitempty"`
	Image        string `yaml:"image"`
	Tag          string `yaml:"tag,omitempty"`
}

// Component describes one installable first-party chart in the Release BOM.
type Component struct {
	Group         string         `yaml:"group"`
	Name          string         `yaml:"name"`
	Chart         string         `yaml:"chart"`
	VersionsKey   string         `yaml:"versionsKey,omitempty"`
	Version       string         `yaml:"version"`
	Repository    string         `yaml:"repository"`
	Namespace     string         `yaml:"namespace,omitempty"`
	Core          bool           `yaml:"core,omitempty"`
	Plugin        bool           `yaml:"plugin,omitempty"`
	SelfRegisters bool           `yaml:"selfRegisters,omitempty"`
	DependsOn     []string       `yaml:"dependsOn,omitempty"`
	Provides      []string       `yaml:"provides,omitempty"`
	Consumes      []string       `yaml:"consumes,omitempty"`
	ImageMappings []ImageMapping `yaml:"imageMappings,omitempty"`
	DefaultValues map[string]any `yaml:"defaultValues,omitempty"`
}

// LoadDefaultBOM loads the built-in Release BOM embedded in the CLI binary.
func LoadDefaultBOM() (*BOM, error) {
	return ParseBOM(defaultBOMData)
}

// LoadBOMFile reads and validates a Release BOM from disk.
func LoadBOMFile(path string) (*BOM, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read BOM %s: %w", path, err)
	}
	return ParseBOM(data)
}

// ParseBOM decodes and validates a Release BOM YAML document.
func ParseBOM(data []byte) (*BOM, error) {
	var bom BOM
	if err := yaml.Unmarshal(data, &bom); err != nil {
		return nil, fmt.Errorf("parse BOM: %w", err)
	}
	if bom.DefaultNamespace == "" {
		bom.DefaultNamespace = DefaultNamespace
	}
	if err := bom.Validate(); err != nil {
		return nil, err
	}
	return &bom, nil
}

// LoadVersionsFile reads a modelsphere environments/default.yaml (extracting its
// top-level `versions:` map) or a flat `key: version` YAML file.
func LoadVersionsFile(path string) (map[string]string, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read versions file %s: %w", path, err)
	}
	return ParseVersionsYAML(data)
}

// ParseVersionsYAML extracts component versions from either a modelsphere
// environments/default.yaml (`versions:` block) or a flat key->version YAML map.
func ParseVersionsYAML(data []byte) (map[string]string, error) {
	var doc map[string]any
	if err := yaml.Unmarshal(data, &doc); err != nil {
		return nil, fmt.Errorf("parse versions YAML: %w", err)
	}
	rawMap := doc
	if nested, ok := doc["versions"]; ok {
		m, ok := nested.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("versions field must be a YAML mapping")
		}
		rawMap = m
	}
	out := make(map[string]string, len(rawMap))
	for k, v := range rawMap {
		if s, ok := v.(string); ok {
			trimmed := strings.TrimSpace(s)
			if trimmed != "" {
				out[k] = trimmed
			}
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no version entries found in YAML")
	}
	return out, nil
}

// LookupVersion resolves a version override for comp from a parsed versions map
// (matching VersionsKey first, then component Name, then Chart name).
func LookupVersion(comp Component, versions map[string]string) string {
	if len(versions) == 0 {
		return ""
	}
	for _, key := range []string{comp.VersionsKey, comp.Name, comp.Chart} {
		if key == "" {
			continue
		}
		if v := strings.TrimSpace(versions[key]); v != "" {
			return v
		}
	}
	return ""
}

// FetchRepoChartVersions resolves the highest stable SemVer for every chart in an
// HTTP chart repository: tries ChartMuseum's /api/charts JSON endpoint first and
// falls back to a standard Helm repository's index.yaml.
func FetchRepoChartVersions(ctx context.Context, baseURL string, client *http.Client) (map[string]string, error) {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		return nil, nil
	}
	if versions, err := FetchChartMuseumVersions(ctx, baseURL, client); err == nil {
		return versions, nil
	}
	return fetchHelmIndexVersions(ctx, baseURL, client)
}

func fetchHelmIndexVersions(ctx context.Context, baseURL string, client *http.Client) (map[string]string, error) {
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/index.yaml", nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("helm repo index.yaml returned HTTP %d", resp.StatusCode)
	}
	var idx struct {
		Entries map[string][]struct {
			Version string `yaml:"version"`
		} `yaml:"entries"`
	}
	if err := yaml.NewDecoder(resp.Body).Decode(&idx); err != nil {
		return nil, fmt.Errorf("decode helm index.yaml: %w", err)
	}
	out := make(map[string]string, len(idx.Entries))
	for chartName, entries := range idx.Entries {
		converted := make([]struct {
			Version string `json:"version"`
		}, len(entries))
		for i, e := range entries {
			converted[i].Version = e.Version
		}
		if best := pickHighestVersion(converted); best != "" {
			out[chartName] = best
		}
	}
	return out, nil
}

// FetchChartMuseumVersions queries ChartMuseum's /api/charts endpoint and returns
// the highest stable SemVer version available for each chart name.
func FetchChartMuseumVersions(ctx context.Context, baseURL string, client *http.Client) (map[string]string, error) {
	baseURL = strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if baseURL == "" {
		return nil, nil
	}
	if client == nil {
		client = &http.Client{Timeout: 10 * time.Second}
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/api/charts", nil)
	if err != nil {
		return nil, err
	}
	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("chartmuseum /api/charts returned HTTP %d", resp.StatusCode)
	}
	var catalog map[string][]struct {
		Version string `json:"version"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&catalog); err != nil {
		return nil, fmt.Errorf("decode chartmuseum catalog: %w", err)
	}
	out := make(map[string]string, len(catalog))
	for chartName, entries := range catalog {
		if best := pickHighestVersion(entries); best != "" {
			out[chartName] = best
		}
	}
	return out, nil
}

func pickHighestVersion(entries []struct {
	Version string `json:"version"`
}) string {
	var bestStable *semver.Version
	var bestAny *semver.Version
	for _, e := range entries {
		v, err := semver.StrictNewVersion(strings.TrimSpace(e.Version))
		if err != nil {
			continue
		}
		if bestAny == nil || v.GreaterThan(bestAny) {
			bestAny = v
		}
		if v.Prerelease() == "" && (bestStable == nil || v.GreaterThan(bestStable)) {
			bestStable = v
		}
	}
	if bestStable != nil {
		return bestStable.Original()
	}
	if bestAny != nil {
		return bestAny.Original()
	}
	return ""
}

// DiscoverOfflineVersions scans <offlineDir>/charts/*.tgz and returns the highest
// SemVer version present for each chart name.
func DiscoverOfflineVersions(offlineDir string) (map[string]string, error) {
	chartsDir := filepath.Join(strings.TrimSpace(offlineDir), "charts")
	entries, err := os.ReadDir(chartsDir)
	if err != nil {
		return nil, fmt.Errorf("read offline charts directory %s: %w", chartsDir, err)
	}
	best := map[string]*semver.Version{}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".tgz") {
			continue
		}
		base := strings.TrimSuffix(entry.Name(), ".tgz")
		chartName, verStr, ok := splitChartArchiveName(base)
		if !ok {
			continue
		}
		v, err := semver.StrictNewVersion(verStr)
		if err != nil {
			continue
		}
		if cur, exists := best[chartName]; !exists || v.GreaterThan(cur) {
			best[chartName] = v
		}
	}
	out := make(map[string]string, len(best))
	for name, v := range best {
		out[name] = v.Original()
	}
	return out, nil
}

func splitChartArchiveName(base string) (string, string, bool) {
	// Walk hyphens from left to right and pick the first suffix that parses as strict SemVer
	// (so names like `console-inference-fleets-0.3.0` split as `console-inference-fleets` + `0.3.0`).
	for i := 0; i < len(base); i++ {
		if base[i] != '-' || i == 0 || i+1 >= len(base) {
			continue
		}
		candidate := base[i+1:]
		if _, err := semver.StrictNewVersion(candidate); err == nil {
			return base[:i], candidate, true
		}
	}
	return "", "", false
}

// Validate enforces BOM structural invariants and acyclic component dependencies.
func (b *BOM) Validate() error {
	if b.BOMVersion == "" {
		return fmt.Errorf("bomVersion is required")
	}
	if len(b.Components) == 0 {
		return fmt.Errorf("BOM must declare at least one component")
	}
	byName := make(map[string]Component, len(b.Components))
	for _, c := range b.Components {
		if err := (pluginapi.PluginIdentity{Group: c.Group, Name: c.Name}).Validate(); err != nil {
			return fmt.Errorf("component %q: %w", c.Name, err)
		}
		if _, dup := byName[c.Name]; dup {
			return fmt.Errorf("duplicate component %q in BOM", c.Name)
		}
		if c.Chart == "" {
			return fmt.Errorf("component %q: chart is required", c.Name)
		}
		if c.Version != "" {
			if _, err := semver.StrictNewVersion(c.Version); err != nil {
				return fmt.Errorf("component %q: version %q is not strict SemVer: %w", c.Name, c.Version, err)
			}
		}
		byName[c.Name] = c
	}
	for _, c := range b.Components {
		for _, dep := range c.DependsOn {
			if _, ok := byName[dep]; !ok {
				return fmt.Errorf("component %q depends on unknown component %q", c.Name, dep)
			}
		}
	}
	if len(b.DefaultStack) == 0 {
		return fmt.Errorf("BOM defaultStack must list at least one component")
	}
	for _, name := range b.DefaultStack {
		if _, ok := byName[name]; !ok {
			return fmt.Errorf("defaultStack references unknown component %q", name)
		}
	}
	all := make([]string, 0, len(b.Components))
	for _, c := range b.Components {
		all = append(all, c.Name)
	}
	if _, err := topoSort(byName, all); err != nil {
		return err
	}
	return nil
}

// ComponentMap indexes BOM components by name.
func (b *BOM) ComponentMap() map[string]Component {
	out := make(map[string]Component, len(b.Components))
	for _, c := range b.Components {
		out[c.Name] = c
	}
	return out
}
