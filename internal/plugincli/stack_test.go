package plugincli

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestStackInstallDryRunAndExportGitOpsCommands(t *testing.T) {
	t.Run("install --dry-run prints standard profile plan", func(t *testing.T) {
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"install", "--profile", "standard", "--mirror", "cn", "--dry-run"})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		text := out.String()
		for _, want := range []string{"modelsphere-system", "console", "swiss", "openresty", "autoconfig", "llmscaleoperator", "model-store", "model-files", "inference-fleets", "modelsphere.dev--swiss"} {
			if !strings.Contains(text, want) {
				t.Fatalf("dry-run output missing %q:\n%s", want, text)
			}
		}
	})

	t.Run("export-gitops writes declarative Plugin CRs", func(t *testing.T) {
		outDir := filepath.Join(t.TempDir(), "gitops")
		var out bytes.Buffer
		cmd := New()
		cmd.SetOut(&out)
		cmd.SetErr(&out)
		cmd.SetArgs([]string{"export-gitops", "--profile", "minimal", "-o", outDir})
		if err := cmd.Execute(); err != nil {
			t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
		}
		if _, err := os.Stat(filepath.Join(outDir, "stack-plan.yaml")); err != nil {
			t.Fatalf("missing stack-plan.yaml: %v", err)
		}
		if _, err := os.Stat(filepath.Join(outDir, "plugins", "modelsphere.dev--swiss.yaml")); err != nil {
			t.Fatalf("missing swiss Plugin CR: %v", err)
		}
	})
}
