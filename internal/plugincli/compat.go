package plugincli

import (
	"fmt"
	"strings"

	"github.com/Masterminds/semver/v3"
	"github.com/modelsphere/console/internal/pluginpackage"
)

// checkCompatibility verifies optional kubeVersion and consoleVersion SemVer
// constraints declared in plugin.yaml before Helm runs.
func checkCompatibility(compat *pluginpackage.Compatibility, kubeVersion, consoleChart string) error {
	if compat == nil {
		return nil
	}
	if compat.KubeVersion != "" && kubeVersion != "" {
		if err := checkSemVerConstraint("kubeVersion", compat.KubeVersion, kubeVersion); err != nil {
			return err
		}
	}
	if compat.ConsoleVersion != "" && consoleChart != "" {
		consoleVer := extractChartVersion(consoleChart)
		if consoleVer != "" {
			if err := checkSemVerConstraint("consoleVersion", compat.ConsoleVersion, consoleVer); err != nil {
				return err
			}
		}
	}
	return nil
}

func checkSemVerConstraint(field, constraintExpr, actualRaw string) error {
	constraint, err := semver.NewConstraint(constraintExpr)
	if err != nil {
		return fmt.Errorf("invalid compatibility.%s constraint %q: %w", field, constraintExpr, err)
	}
	normalized := normalizeSemVer(actualRaw)
	parsed, err := semver.NewVersion(normalized)
	if err != nil {
		return fmt.Errorf("cannot parse %s %q as SemVer for compatibility check: %w", field, actualRaw, err)
	}
	if !constraint.Check(parsed) {
		return fmt.Errorf("plugin requires %s %s, cluster has %s", field, constraintExpr, actualRaw)
	}
	return nil
}

func normalizeSemVer(raw string) string {
	v := strings.TrimSpace(strings.TrimPrefix(raw, "v"))
	if base, _, ok := strings.Cut(v, "+"); ok {
		v = base
	}
	// Strip prerelease suffix for baseline version matching (e.g. 0.3.0-git76461cf -> 0.3.0).
	if base, _, ok := strings.Cut(v, "-"); ok {
		v = base
	}
	return v
}

// extractChartVersion extracts the version suffix from a Helm chart label like "console-0.3.0".
func extractChartVersion(chart string) string {
	idx := strings.LastIndex(chart, "-")
	if idx < 0 || idx+1 >= len(chart) {
		return ""
	}
	candidate := chart[idx+1:]
	if len(candidate) > 0 && candidate[0] >= '0' && candidate[0] <= '9' {
		return candidate
	}
	// Handle prerelease chart labels like console-0.3.0-rc.1 by scanning for -<digit>.
	for i := 0; i < len(chart)-1; i++ {
		if chart[i] == '-' && chart[i+1] >= '0' && chart[i+1] <= '9' {
			return chart[i+1:]
		}
	}
	return ""
}
