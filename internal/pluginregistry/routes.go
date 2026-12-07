package pluginregistry

import (
	"encoding/base64"
	"fmt"
	"net/url"
	"path"
	"regexp"
	"strings"

	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/iam"
)

// Route aliases the ReverseProxy CRD independently of the Plugin schema.
type Route = iam.ReverseProxy

// ValidateReverseProxy checks that a live ReverseProxy CR is safe to serve.
// It supports the full ReverseProxy directive set while protecting Console-owned
// API prefixes and preventing auth/skipAuthentication contradictions.
func ValidateReverseProxy(route Route) error {
	rawPath := route.Spec.Matcher.Path
	if rawPath == "" || !strings.HasPrefix(rawPath, "/") {
		return fmt.Errorf("ReverseProxy matcher.path must start with /")
	}
	hasWildcard := strings.HasSuffix(rawPath, "*")
	wildcardPrefix := strings.TrimSuffix(rawPath, "*")
	prefix := strings.TrimSuffix(wildcardPrefix, "/")
	if prefix == "" {
		return fmt.Errorf("ReverseProxy matcher.path %q cannot match root", rawPath)
	}
	if path.Clean(prefix) != prefix || strings.ContainsAny(prefix, "%\\?#*") {
		return fmt.Errorf("ReverseProxy matcher.path %q is not a clean path", rawPath)
	}
	if isConsoleReservedPath(prefix, hasWildcard, wildcardPrefix) {
		return fmt.Errorf("ReverseProxy prefix %q is reserved by console", prefix)
	}

	directives := route.Spec.Directives
	if directives.SkipAuthentication && directives.AuthProxy {
		return fmt.Errorf("ReverseProxy cannot enable both skipAuthentication and authProxy")
	}
	if directives.StripPathPrefix != "" && (!strings.HasPrefix(directives.StripPathPrefix, "/") || strings.Contains(directives.StripPathPrefix, "..")) {
		return fmt.Errorf("ReverseProxy stripPathPrefix %q is invalid", directives.StripPathPrefix)
	}
	for _, rule := range directives.Rewrite {
		if _, err := regexp.Compile(rule.From); err != nil {
			return fmt.Errorf("ReverseProxy rewrite regex %q: %w", rule.From, err)
		}
	}
	for _, rule := range directives.Replace {
		if rule.From == "" {
			continue
		}
		if _, err := regexp.Compile(rule.From); err != nil {
			return fmt.Errorf("ReverseProxy replace regex %q: %w", rule.From, err)
		}
	}

	upstream := route.Spec.Upstream
	parsed, err := url.Parse(upstream.Scheme + "://" + upstream.Host)
	if err != nil || (upstream.Scheme != "http" && upstream.Scheme != "https") || parsed.Hostname() != upstream.Host || parsed.User != nil || parsed.Path != "" || upstream.Port < 1 || upstream.Port > 65535 {
		return fmt.Errorf("invalid ReverseProxy upstream")
	}
	if upstream.CABundle != "" {
		if _, err := base64.StdEncoding.DecodeString(upstream.CABundle); err != nil {
			return fmt.Errorf("invalid ReverseProxy caBundle: %w", err)
		}
	}
	return nil
}

func isConsoleReservedPath(prefix string, hasWildcard bool, wildcardPrefix string) bool {
	if prefix == "/api" || config.ReservedAPIPrefix(prefix) {
		return true
	}
	for _, reserved := range []string{
		"/api",
		"/oauth",
		"/v1",
		"/plugins",
		"/healthz",
		"/readyz",
		"/.well-known",
		"/oapis/console.modelsphere.dev",
		"/oapis/iam.theriseunion.io",
		"/oapis/router.modelsphere.dev",
		"/oapis/resources.modelsphere.dev",
	} {
		if prefix == reserved || strings.HasPrefix(prefix, reserved+"/") {
			return true
		}
		if hasWildcard && (strings.HasPrefix(reserved, wildcardPrefix) || strings.HasPrefix(reserved+"/", wildcardPrefix)) {
			return true
		}
	}
	return false
}
