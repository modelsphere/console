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
	if strings.Contains(c.Platform.ChartMuseumURL, ".cluster.local") {
		t.Fatalf("chartMuseumURL must not hardcode .cluster.local: %q", c.Platform.ChartMuseumURL)
	}

	// Bundled Swiss must render both the shared auth Secret (with no subchart
	// duplicate) and the ReverseProxy CR carrying the exact same proxyKey.
	full, err := helmTemplate(t, on...)
	if err != nil {
		t.Fatalf("helm template full bundled swiss: %v\n%s", err, full)
	}
	if strings.Count(full, "name: console-swiss-auth") != 1 {
		t.Fatalf("expected exactly one console-swiss-auth Secret, got %d", strings.Count(full, "name: console-swiss-auth"))
	}
	rp, err := helmTemplate(t, append(on, "--show-only", "templates/swiss-reverseproxy.yaml")...)
	if err != nil {
		t.Fatalf("helm template bundled swiss reverseproxy: %v\n%s", err, rp)
	}
	for _, want := range []string{
		"kind: Secret",
		"name: console-swiss-auth",
		"kind: ReverseProxy",
		"modelsphere.dev/backend: swiss",
		"path: /oapis/swiss.modelsphere.dev/v1alpha1/*",
		`host: "console-swiss.modelsphere.svc"`,
		"port: 80",
		"authProxy: true",
		`to: "/api$1"`,
	} {
		if !strings.Contains(rp, want) {
			t.Fatalf("bundled swiss template missing %q:\n%s", want, rp)
		}
	}
	if strings.Contains(rp, "<nil>") {
		t.Fatalf("bundled swiss Secret/ReverseProxy contains nil template interpolation:\n%s", rp)
	}
	// Verify Secret proxyKey and ReverseProxy Authorization Bearer header match byte-for-byte.
	var secretKey, rpBearer string
	for _, line := range strings.Split(rp, "\n") {
		trimmed := strings.TrimSpace(line)
		if strings.HasPrefix(trimmed, `proxyKey: "`) {
			secretKey = strings.TrimSuffix(strings.TrimPrefix(trimmed, `proxyKey: "`), `"`)
		}
		if strings.HasPrefix(trimmed, `- "Authorization Bearer `) {
			rpBearer = strings.TrimSuffix(strings.TrimPrefix(trimmed, `- "Authorization Bearer `), `"`)
		}
	}
	if secretKey == "" || secretKey != rpBearer {
		t.Fatalf("bundled swiss proxyKey mismatch: secret=%q reverseProxy=%q\n%s", secretKey, rpBearer, rp)
	}

	// Disabling swiss.reverseProxy omits ReverseProxy while keeping the auth Secret.
	rpDisabled, err := helmTemplate(t, append(on, "--set", "swiss.reverseProxy.enabled=false", "--show-only", "templates/swiss-reverseproxy.yaml")...)
	if err != nil {
		t.Fatalf("helm template bundled swiss reverseProxy disabled: %v\n%s", err, rpDisabled)
	}
	if strings.Contains(rpDisabled, "kind: ReverseProxy") {
		t.Fatalf("swiss.reverseProxy.enabled=false must not emit ReverseProxy:\n%s", rpDisabled)
	}
	if !strings.Contains(rpDisabled, "name: console-swiss-auth") {
		t.Fatalf("swiss.reverseProxy.enabled=false must still render console-swiss-auth Secret:\n%s", rpDisabled)
	}

	// swiss.auth.create=true on a fresh install (no live Secret and no explicit proxyKey) must fail clearly.
	outCreate, err := helmTemplate(t, append(on, "--set", "swiss.auth.create=true")...)
	if err == nil || !strings.Contains(outCreate, "swiss.auth.create=true cannot share a newly generated proxyKey") {
		t.Fatalf("expected clear refusal for swiss.auth.create=true without shared key, got err=%v\n%s", err, outCreate)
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

func TestHelmExternalSwissIPv6HostAndPort(t *testing.T) {
	cases := []struct {
		name     string
		url      string
		wantHost string
		wantPort string
		wantSch  string
	}{
		{
			name:     "ipv6-with-explicit-port",
			url:      "http://[2001:db8::1]:8080/api",
			wantHost: `host: "[2001:db8::1]"`,
			wantPort: "port: 8080",
			wantSch:  `scheme: "http"`,
		},
		{
			name:     "ipv6-default-https-port",
			url:      "https://[2001:db8::1]/api",
			wantHost: `host: "[2001:db8::1]"`,
			wantPort: "port: 443",
			wantSch:  `scheme: "https"`,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			rp, err := helmTemplate(t, "--set", "externalSwiss.url="+tc.url, "--show-only", "templates/swiss-reverseproxy.yaml")
			if err != nil {
				t.Fatalf("helm template %s: %v\n%s", tc.url, err, rp)
			}
			for _, want := range []string{tc.wantSch, tc.wantHost, tc.wantPort} {
				if !strings.Contains(rp, want) {
					t.Fatalf("IPv6 ReverseProxy missing %q:\n%s", want, rp)
				}
			}
		})
	}
}

func TestHelmSwissTwiceIsRefused(t *testing.T) {
	out, err := helmTemplate(t, "--set", "swiss.enabled=true", "--set", "swiss.rbac.namespaces={models}",
		"--set", "externalSwiss.url=http://swiss.swiss.svc:80/api")
	if err == nil || !strings.Contains(out, "swiss.enabled installs a swissd and externalSwiss.url names another") {
		t.Fatalf("want a refusal naming both, got err=%v\n%s", err, out)
	}
}

func TestHelmBundledSwissSupportsEmptyDirPersistence(t *testing.T) {
	out, err := helmTemplate(t,
		"--set", "swiss.enabled=true",
		"--set", "swiss.rbac.namespaces={models}",
		"--set", "swiss.persistence.enabled=false",
	)
	if err != nil {
		t.Fatalf("helm template with swiss.persistence.enabled=false failed: %v\n%s", err, out)
	}
	if strings.Contains(out, "kind: PersistentVolumeClaim") {
		t.Fatalf("expected no PVC when swiss.persistence.enabled=false:\n%s", out)
	}
}

func TestHelmChartMuseumSecurityDefaultsAndOptIns(t *testing.T) {
	cm, err := helmTemplate(t, "--show-only", "templates/chartmuseum.yaml")
	if err != nil {
		t.Fatalf("helm template chartmuseum: %v\n%s", err, cm)
	}
	if strings.Contains(cm, "--allow-overwrite") {
		t.Fatalf("chartmuseum must not enable --allow-overwrite by default:\n%s", cm)
	}
	for _, want := range []string{
		"kind: Secret",
		"name: console-console-chartmuseum-auth",
		"name: BASIC_AUTH_USER",
		"name: BASIC_AUTH_PASS",
		"kind: NetworkPolicy",
		"name: console-console-chartmuseum",
		"app.kubernetes.io/name: console",
		"app.kubernetes.io/instance: console",
	} {
		if !strings.Contains(cm, want) {
			t.Fatalf("chartmuseum template missing %q:\n%s", want, cm)
		}
	}

	dep, err := helmTemplate(t, "--show-only", "templates/deployment.yaml")
	if err != nil {
		t.Fatalf("helm template deployment: %v\n%s", err, dep)
	}
	for _, want := range []string{
		"name: CONSOLE_CHARTMUSEUM_USER",
		"name: CONSOLE_CHARTMUSEUM_PASS",
		`name: "console-console-chartmuseum-auth"`,
	} {
		if !strings.Contains(dep, want) {
			t.Fatalf("console deployment missing ChartMuseum auth env %q:\n%s", want, dep)
		}
	}

	// Opt-ins: allowOverwrite=true, existingSecret, networkPolicy.enabled=false.
	optIn, err := helmTemplate(t,
		"--set", "chartmuseum.allowOverwrite=true",
		"--set", "chartmuseum.auth.existingSecret=custom-cm-secret",
		"--set", "chartmuseum.networkPolicy.enabled=false",
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("helm template chartmuseum opt-ins: %v\n%s", err, optIn)
	}
	if !strings.Contains(optIn, "--allow-overwrite") {
		t.Fatalf("allowOverwrite=true must add --allow-overwrite:\n%s", optIn)
	}
	if strings.Contains(optIn, "kind: Secret") {
		t.Fatalf("existingSecret must suppress generated chartmuseum Secret:\n%s", optIn)
	}
	if !strings.Contains(optIn, `name: "custom-cm-secret"`) {
		t.Fatalf("existingSecret must be referenced by ChartMuseum env:\n%s", optIn)
	}
	if strings.Contains(optIn, "kind: NetworkPolicy") {
		t.Fatalf("networkPolicy.enabled=false must omit NetworkPolicy:\n%s", optIn)
	}
}
