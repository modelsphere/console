package pluginregistry

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/Masterminds/semver/v3"
	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"k8s.io/apimachinery/pkg/util/validation"
	sigyaml "sigs.k8s.io/yaml"
)

const maxUninstallPrecheckTimeoutSeconds = 25

var uiPermissionKey = regexp.MustCompile(`^(apps|batch|[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)+)/([a-z0-9]([-a-z0-9]*[a-z0-9])?)(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*\.[a-z][a-z0-9-]*$`)

// ParsePluginMeta decodes plugin.yaml while tolerating unknown extension fields
// and validates the required plugin metadata contract.
func ParsePluginMeta(data []byte) (*pluginapi.PluginMeta, error) {
	var meta pluginapi.PluginMeta
	if err := sigyaml.Unmarshal(data, &meta); err != nil {
		return nil, err
	}
	if err := validatePluginMeta(&meta); err != nil {
		return nil, err
	}
	return &meta, nil
}

func validatePluginMeta(meta *pluginapi.PluginMeta) error {
	if meta == nil {
		return fmt.Errorf("plugin metadata is required")
	}
	if err := meta.Identity().Validate(); err != nil {
		return err
	}
	if meta.APIVersion != "v1" {
		return fmt.Errorf("plugin apiVersion %q must be v1", meta.APIVersion)
	}
	if meta.Version == "" {
		return fmt.Errorf("plugin version is required")
	}
	if _, err := semver.StrictNewVersion(meta.Version); err != nil {
		return fmt.Errorf("plugin version %q is not valid SemVer: %w", meta.Version, err)
	}
	if meta.ImageContract != "" && meta.ImageContract != "v1" {
		return fmt.Errorf("unsupported plugin imageContract %q", meta.ImageContract)
	}
	if err := validateCompatibility(meta.Compatibility); err != nil {
		return err
	}
	if err := validateUninstallPrecheck(meta.UninstallPrecheck); err != nil {
		return err
	}
	return validateRoleTemplateUIPermissions(meta)
}

func validateCompatibility(compat *pluginapi.PluginCompatibility) error {
	if compat == nil {
		return nil
	}
	for _, item := range []struct {
		field string
		value string
	}{
		{"compatibility.kubeVersion", compat.KubeVersion},
		{"compatibility.consoleVersion", compat.ConsoleVersion},
		{"compatibility.sdkVersion", compat.SDKVersion},
	} {
		if item.value == "" {
			continue
		}
		if _, err := semver.NewConstraint(item.value); err != nil {
			return fmt.Errorf("%s %q is not a valid SemVer constraint: %w", item.field, item.value, err)
		}
	}
	return nil
}

func validateUninstallPrecheck(precheck *pluginapi.UninstallPrecheck) error {
	if precheck == nil {
		return nil
	}
	p := precheck.Path
	if !strings.HasPrefix(p, "/oapis/") || strings.ContainsAny(p, "?#") || strings.Contains(p, "..") {
		return fmt.Errorf("uninstallPrecheck.path %q must be an /oapis/ path without query, fragment or '..'", p)
	}
	if precheck.TimeoutSeconds < 0 || precheck.TimeoutSeconds > maxUninstallPrecheckTimeoutSeconds {
		return fmt.Errorf("uninstallPrecheck.timeoutSeconds %d must be between 1 and %d", precheck.TimeoutSeconds, maxUninstallPrecheckTimeoutSeconds)
	}
	return nil
}

func validateRoleTemplateUIPermissions(meta *pluginapi.PluginMeta) error {
	uiGroup := meta.Name + "." + meta.Group
	for _, tmpl := range meta.RoleTemplates {
		if len(tmpl.UIPermissions) == 0 {
			continue
		}
		if errs := validation.IsDNS1123Label(meta.Name); len(errs) > 0 {
			return fmt.Errorf("plugin name %q must be a single DNS label to own UI permissions: %s", meta.Name, strings.Join(errs, "; "))
		}
		if errs := validation.IsDNS1123Subdomain(uiGroup); len(errs) > 0 {
			return fmt.Errorf("derived plugin UI group %q is invalid: %s", uiGroup, strings.Join(errs, "; "))
		}
		seen := make(map[string]bool, len(tmpl.UIPermissions))
		for _, key := range tmpl.UIPermissions {
			if !uiPermissionKey.MatchString(key) {
				return fmt.Errorf("role template %q has invalid UI permission %q", tmpl.Name, key)
			}
			if group, _, _ := strings.Cut(key, "/"); group != uiGroup {
				return fmt.Errorf("role template %q UI permission %q is outside plugin UI group %q", tmpl.Name, key, uiGroup)
			}
			if seen[key] {
				return fmt.Errorf("role template %q repeats UI permission %q", tmpl.Name, key)
			}
			seen[key] = true
		}
	}
	return nil
}
