package plugincli

import (
	"strings"
	"testing"

	"github.com/modelsphere/console/internal/pluginpackage"
)

func TestCheckCompatibility(t *testing.T) {
	compat := &pluginpackage.Compatibility{
		KubeVersion:    ">=1.25.0",
		ConsoleVersion: ">=0.3.0 <1.0.0",
	}
	if err := checkCompatibility(compat, "v1.31.2+k3s1", "console-0.3.0-git76461cf"); err != nil {
		t.Fatalf("expected compatible versions to pass, got %v", err)
	}
	if err := checkCompatibility(compat, "v1.23.5", "console-0.3.0"); err == nil || !strings.Contains(err.Error(), "kubeVersion") {
		t.Fatalf("expected kubeVersion mismatch, got %v", err)
	}
	if err := checkCompatibility(compat, "v1.31.0", "console-0.2.2"); err == nil || !strings.Contains(err.Error(), "consoleVersion") {
		t.Fatalf("expected consoleVersion mismatch, got %v", err)
	}
}
