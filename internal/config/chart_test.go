package config

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

// helm refuses to render the chart before its dependencies are fetched, even
// with swiss.enabled off. CI fetches them; locally that is one command.
func requireChartDependencies(t *testing.T, root string) {
	t.Helper()
	if m, _ := filepath.Glob(filepath.Join(root, "helm", "console", "charts", "swiss-*.tgz")); len(m) == 0 {
		t.Skip("chart dependencies not fetched: helm dependency build helm/console")
	}
}

// renderChartConfig templates the chart's ConfigMap and loads the console.yaml
// out of it, so the chart and the loader are checked against each other rather
// than against a copy of what the chart is believed to emit.
func renderChartConfig(t *testing.T, args ...string) *Config {
	t.Helper()
	if _, err := exec.LookPath("helm"); err != nil {
		t.Skip("helm is not installed")
	}

	root := filepath.Join("..", "..")
	requireChartDependencies(t, root)
	argv := append([]string{
		"template", "console", filepath.Join(root, "helm", "console"),
		"--namespace", "modelsphere",
		"--show-only", "templates/configmap.yaml",
	}, args...)
	cmd := exec.Command("helm", argv...)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("helm template: %v\n%s", err, stderr.String())
	}

	var configMap struct {
		Data map[string]string `yaml:"data"`
	}
	if err := yaml.Unmarshal(out, &configMap); err != nil {
		t.Fatal(err)
	}
	document := configMap.Data["console.yaml"]
	if document == "" {
		t.Fatal("rendered ConfigMap has no console.yaml")
	}
	path := filepath.Join(t.TempDir(), "console.yaml")
	if err := os.WriteFile(path, []byte(document), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := Load(path)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestHelmExistingStackExampleProducesValidConfig(t *testing.T) {
	root := filepath.Join("..", "..")
	c := renderChartConfig(t, "--values", filepath.Join(root, "helm", "console", "values-existing-stack.example.yaml"))
	c.Server.Auth.JWTSecret = "test"
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
}

// auth.disabled has to survive the whole path -- values, template, loader -- and
// carry the one thing that makes it useful: no signing key is needed, because
// nothing is signed.
func TestHelmAuthDisabledNeedsNoSigningKey(t *testing.T) {
	c := renderChartConfig(t, "--set", "auth.disabled=true")
	if !c.Server.Auth.Disabled {
		t.Fatal("auth.disabled=true did not reach the rendered config")
	}
	if err := c.Validate(); err != nil {
		t.Fatalf("validate without a jwtSecret: %v", err)
	}
}

func TestHelmAuthEnabledStillNeedsASigningKey(t *testing.T) {
	c := renderChartConfig(t)
	if c.Server.Auth.Disabled {
		t.Fatal("auth is disabled by default")
	}
	if err := c.Validate(); err == nil {
		t.Fatal("validate accepted an empty jwtSecret while auth is enabled")
	}
}

func TestHelmSelfAPIKeysSiteRequiresRouterAndLogin(t *testing.T) {
	args := []string{"--set", "router.selfAPIKeysSite=site-a", "--set", "playground.gateway.profile=console/gateway",
		"--set", "router.fleetAccess.site=site-a", "--set", "router.fleetAccess.namespace=models",
		"--set", "router.fleetAccess.gatewayNamespace=higress-system", "--set-string", "router.fleetAccess.gatewayURL=http://higress"}
	cfg := renderChartConfig(t, args...)
	cfg.Server.Auth.JWTSecret = "test"
	if cfg.Router.SelfAPIKeysSite != "site-a" {
		t.Fatal("site ID did not reach the Router config")
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	cfg.Server.Auth.Disabled = true
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "selfAPIKeysSite") {
		t.Fatalf("self-service without a login: %v", err)
	}
	if output, err := helmTemplate(t, append(args, "--set", "router.enabled=false")...); err == nil || !strings.Contains(output, "selfAPIKeysSite") {
		t.Fatalf("self-service without the router: %v, %s", err, output)
	}
}

func TestHelmFleetAccessPinsTargetNamespaces(t *testing.T) {
	args := []string{"--set", "playground.gateway.profile=console/gateway",
		"--set", "router.fleetAccess.site=site-a",
		"--set", "router.fleetAccess.namespace=models",
		"--set", "router.fleetAccess.gatewayNamespace=higress-system"}
	cfg := renderChartConfig(t, args...)
	cfg.Server.Auth.JWTSecret = "test"
	if cfg.Router.FleetAccess == nil || cfg.Router.FleetAccess.Namespace != "models" ||
		cfg.Router.FleetAccess.GatewayNamespace != "higress-system" || cfg.Router.FleetAccess.Site != "site-a" {
		t.Fatalf("invalid Fleet access config: %+v", cfg.Router.FleetAccess)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	cfg.Router.SelfAPIKeysSite = "different"
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "fleetAccess.site") {
		t.Fatalf("mismatched site IDs: %v", err)
	}
	out, err := helmTemplate(t, append(args, "--show-only", "templates/fleet-access-rbac.yaml")...)
	if err != nil || !strings.Contains(out, "namespace: models") ||
		!strings.Contains(out, "namespace: modelsphere") || !strings.Contains(out, `resourceNames: ["kube-system"]`) {
		t.Fatalf("Fleet access RBAC: %v, %s", err, out)
	}
	for _, forbidden := range []string{"-gateway-verify", "endpointslices", "pods/portforward", "namespace: higress-system"} {
		if strings.Contains(out, forbidden) {
			t.Fatalf("Fleet access must not grant gateway inspection permissions (%s): %s", forbidden, out)
		}
	}
}

func TestHelmManagedInferenceWithoutLegacyGateway(t *testing.T) {
	const gateway = "http://higress-gateway.higress-system.svc:8080"
	cfg := renderChartConfig(t, "--set", "router.selfAPIKeysSite=site-a", "--set", "router.fleetAccess.site=site-a",
		"--set", "router.fleetAccess.namespace=models", "--set", "router.fleetAccess.gatewayNamespace=higress-system",
		"--set-string", "router.fleetAccess.gatewayURL="+gateway)
	cfg.Server.Auth.JWTSecret = "test"
	if !cfg.Router.Enabled() || cfg.Router.FleetAccess == nil || cfg.Router.FleetAccess.GatewayURL != gateway {
		t.Fatalf("invalid managed inference configuration: %+v", cfg.Router)
	}
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	for _, invalid := range []string{gateway + "/v1", gateway + "?model=x", "http://user:pw@gateway", "ftp://gateway"} {
		cfg.Router.FleetAccess.GatewayURL = invalid
		if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "gatewayURL") {
			t.Fatalf("invalid managed gateway %q: %v", invalid, err)
		}
	}
}

// The swiss subchart: swissd is wired via its ReverseProxy CR rather than a
// static console.yaml backend entry, console reads its site profile for the
// gateway, and swissd keeps its own login on.
func TestHelmSwissSubchartIsWiredIn(t *testing.T) {
	on := []string{"--set", "swiss.enabled=true", "--set", "swiss.rbac.namespaces={models}"}
	c := renderChartConfig(t, on...)
	c.Server.Auth.JWTSecret = "test"
	if err := c.Validate(); err != nil {
		t.Fatal(err)
	}
	byName := map[string]Backend{}
	for _, b := range c.Backends {
		byName[b.Name] = b
	}
	if _, staticSwiss := byName["swiss"]; staticSwiss {
		t.Fatalf("swiss must not be emitted as a static console.yaml backend: %+v", byName["swiss"])
	}
	if g := byName["llm"].Gateway; g == nil || g.Profile != "modelsphere/console-swiss-profile" {
		t.Fatalf("llm backend = %+v, want swissd's site profile", byName["llm"])
	}

	out, err := exec.Command("helm", append([]string{"template", "console", filepath.Join("..", "..", "helm", "console"),
		"--namespace", "modelsphere", "--show-only", "charts/swiss/templates/configmap.yaml"}, on...)...).CombinedOutput()
	if err != nil {
		t.Fatalf("helm template: %v\n%s", err, out)
	}
	if bytes.Contains(out, []byte("disabled: true")) || !bytes.Contains(out, []byte("dir: /etc/swiss-auth")) {
		t.Fatalf("swissd's login must stay on behind console:\n%s", out)
	}
}

func helmTemplate(t *testing.T, args ...string) (string, error) {
	t.Helper()
	if _, err := exec.LookPath("helm"); err != nil {
		t.Skip("helm is not installed")
	}
	root := filepath.Join("..", "..")
	requireChartDependencies(t, root)
	out, err := exec.Command("helm", append([]string{"template", "console", filepath.Join(root, "helm", "console"),
		"--namespace", "modelsphere"}, args...)...).CombinedOutput()
	return string(out), err
}

// A swissd installed elsewhere is wired via a ReverseProxy CR targeting
// externalSwiss.url and its site profile feeds the Playground gateway.
func TestHelmExternalSwissIsWiredIn(t *testing.T) {
	example := filepath.Join("..", "..", "helm", "console", "values-existing-stack.example.yaml")
	c := renderChartConfig(t, "--values", example)
	byName := map[string]Backend{}
	for _, b := range c.Backends {
		byName[b.Name] = b
	}
	if _, staticSwiss := byName["swiss"]; staticSwiss {
		t.Fatalf("externalSwiss must be wired via ReverseProxy CR, not static backend: %+v", byName["swiss"])
	}
	if g := byName["llm"].Gateway; g == nil || g.Profile != "swiss-system/swiss-profile" {
		t.Fatalf("llm backend = %+v, want externalSwiss.profile", byName["llm"])
	}

	rp, err := helmTemplate(t, "--values", example, "--set", "externalSwiss.proxyKey.value=test-key", "--show-only", "templates/swiss-reverseproxy.yaml")
	if err != nil {
		t.Fatalf("helm template: %v\n%s", err, rp)
	}
	for _, want := range []string{
		"kind: ReverseProxy",
		"modelsphere.dev/backend: swiss",
		"path: /oapis/swiss.modelsphere.dev/v1alpha1/*",
		`host: "swiss.swiss-system.svc"`,
		"port: 80",
		"authProxy: true",
		`to: "/api$1"`,
		`"Authorization Bearer test-key"`,
	} {
		if !strings.Contains(rp, want) {
			t.Fatalf("swiss ReverseProxy missing %q:\n%s", want, rp)
		}
	}

	disabled, err := helmTemplate(t, "--values", example, "--set", "externalSwiss.reverseProxy.enabled=false")
	if err != nil {
		t.Fatalf("helm template with reverseProxy disabled: %v\n%s", err, disabled)
	}
	if strings.Contains(disabled, "kind: ReverseProxy") {
		t.Fatalf("externalSwiss.reverseProxy.enabled=false must not emit ReverseProxy:\n%s", disabled)
	}
}

func TestHelmSwissTwiceIsRefused(t *testing.T) {
	out, err := helmTemplate(t, "--set", "swiss.enabled=true", "--set", "swiss.rbac.namespaces={models}",
		"--set", "externalSwiss.url=http://swiss.swiss.svc:80/api")
	if err == nil || !strings.Contains(out, "swiss.enabled installs a swissd and externalSwiss.url names another") {
		t.Fatalf("want a refusal naming both, got err=%v\n%s", err, out)
	}
}
