package stack

import (
	"fmt"
	"os"
	"path/filepath"

	sigyaml "sigs.k8s.io/yaml"
)

// ExportGitOps writes declarative Plugin CR manifests (ADR-0007 style) and a
// stack summary into outDir for ArgoCD / Flux or kubectl apply.
func ExportGitOps(plan *InstallPlan, outDir string) ([]string, error) {
	if plan == nil {
		return nil, fmt.Errorf("install plan is required")
	}
	pluginsDir := filepath.Join(outDir, "plugins")
	if err := os.MkdirAll(pluginsDir, 0755); err != nil {
		return nil, fmt.Errorf("create gitops directory: %w", err)
	}

	written := make([]string, 0, len(plan.Steps)+1)

	type summaryStep struct {
		Name       string `json:"name"`
		Chart      string `json:"chart"`
		Version    string `json:"version"`
		Namespace  string `json:"namespace"`
		Repository string `json:"repository,omitempty"`
		Core       bool   `json:"core,omitempty"`
		PluginCR   string `json:"pluginCR,omitempty"`
	}
	summary := struct {
		BOMVersion string        `json:"bomVersion"`
		Profile    string        `json:"profile"`
		Namespace  string        `json:"namespace"`
		Mirror     string        `json:"mirror,omitempty"`
		Registry   string        `json:"registry,omitempty"`
		Steps      []summaryStep `json:"steps"`
	}{
		BOMVersion: plan.BOMVersion,
		Profile:    plan.Profile,
		Namespace:  plan.Namespace,
		Mirror:     plan.Mirror,
		Registry:   plan.Registry,
	}

	for _, step := range plan.Steps {
		item := summaryStep{
			Name:       step.Component.Name,
			Chart:      step.Component.Chart,
			Version:    step.Version,
			Namespace:  step.Namespace,
			Repository: step.Repository,
			Core:       step.Component.Core,
		}
		if step.PluginCR != nil {
			crPath := filepath.Join(pluginsDir, step.PluginCR.Name+".yaml")
			raw, err := sigyaml.Marshal(step.PluginCR)
			if err != nil {
				return nil, fmt.Errorf("marshal Plugin CR %s: %w", step.PluginCR.Name, err)
			}
			if err := os.WriteFile(crPath, raw, 0644); err != nil {
				return nil, fmt.Errorf("write %s: %w", crPath, err)
			}
			item.PluginCR = filepath.Join("plugins", step.PluginCR.Name+".yaml")
			written = append(written, crPath)
		}
		summary.Steps = append(summary.Steps, item)
	}

	summaryPath := filepath.Join(outDir, "stack-plan.yaml")
	summaryBytes, err := sigyaml.Marshal(summary)
	if err != nil {
		return nil, fmt.Errorf("marshal stack summary: %w", err)
	}
	if err := os.WriteFile(summaryPath, summaryBytes, 0644); err != nil {
		return nil, fmt.Errorf("write %s: %w", summaryPath, err)
	}
	written = append([]string{summaryPath}, written...)
	return written, nil
}
