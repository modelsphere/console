package stack

import (
	_ "embed"
	"fmt"
	"os"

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
		if _, err := semver.StrictNewVersion(c.Version); err != nil {
			return fmt.Errorf("component %q: version %q is not strict SemVer: %w", c.Name, c.Version, err)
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
