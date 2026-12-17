package config

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"io"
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

func decodeYAMLDocs(t *testing.T, raw string) []map[string]any {
	t.Helper()
	dec := yaml.NewDecoder(strings.NewReader(raw))
	var docs []map[string]any
	for {
		var doc map[string]any
		err := dec.Decode(&doc)
		if err == io.EOF {
			return docs
		}
		if err != nil {
			t.Fatalf("decode YAML: %v\n%s", err, raw)
		}
		if len(doc) > 0 {
			docs = append(docs, doc)
		}
	}
}

func findDocByKind(docs []map[string]any, kind string) map[string]any {
	for _, d := range docs {
		if d["kind"] == kind {
			return d
		}
	}
	return nil
}

func podTemplateAnnotation(doc map[string]any, key string) (string, bool) {
	spec, _ := doc["spec"].(map[string]any)
	tmpl, _ := spec["template"].(map[string]any)
	meta, _ := tmpl["metadata"].(map[string]any)
	anns, _ := meta["annotations"].(map[string]any)
	if anns == nil {
		return "", false
	}
	val, ok := anns[key]
	if !ok {
		return "", false
	}
	s, ok := val.(string)
	return s, ok
}

func networkPolicyFrom(t *testing.T, raw string) []map[string]any {
	t.Helper()
	np := findDocByKind(decodeYAMLDocs(t, raw), "NetworkPolicy")
	if np == nil {
		t.Fatalf("expected NetworkPolicy:\n%s", raw)
	}
	spec := np["spec"].(map[string]any)
	ingress := spec["ingress"].([]any)
	rule := ingress[0].(map[string]any)
	rawFrom := rule["from"].([]any)
	out := make([]map[string]any, 0, len(rawFrom))
	for _, item := range rawFrom {
		out = append(out, item.(map[string]any))
	}
	return out
}

func hasPodPeer(peers []map[string]any, want map[string]string) bool {
	for _, p := range peers {
		ps, _ := p["podSelector"].(map[string]any)
		ml, _ := ps["matchLabels"].(map[string]any)
		if len(ml) != len(want) {
			continue
		}
		match := true
		for k, v := range want {
			if ml[k] != v {
				match = false
				break
			}
		}
		if match {
			return true
		}
	}
	return false
}

func renderChartMuseumChecksums(t *testing.T, extraArgs ...string) (string, bool, string, bool) {
	t.Helper()
	cmArgs := append(append([]string{}, extraArgs...), "--show-only", "templates/chartmuseum.yaml")
	cmRaw, err := helmTemplate(t, cmArgs...)
	if err != nil {
		t.Fatalf("helm template chartmuseum (%v): %v\n%s", extraArgs, err, cmRaw)
	}
	depArgs := append(append([]string{}, extraArgs...), "--show-only", "templates/deployment.yaml")
	depRaw, err := helmTemplate(t, depArgs...)
	if err != nil {
		t.Fatalf("helm template deployment (%v): %v\n%s", extraArgs, err, depRaw)
	}
	cmDep := findDocByKind(decodeYAMLDocs(t, cmRaw), "Deployment")
	consoleDep := findDocByKind(decodeYAMLDocs(t, depRaw), "Deployment")
	cmSum, cmOK := podTemplateAnnotation(cmDep, "checksum/chartmuseum-auth")
	consoleSum, consoleOK := podTemplateAnnotation(consoleDep, "checksum/chartmuseum-auth")
	return cmSum, cmOK, consoleSum, consoleOK
}

func TestHelmChartMuseumSwissReadAndAuthChecksum(t *testing.T) {
	// Default standalone install keeps GET authenticated and admits only Console pods.
	defRaw, err := helmTemplate(t, "--show-only", "templates/chartmuseum.yaml")
	if err != nil {
		t.Fatalf("default chartmuseum template: %v\n%s", err, defRaw)
	}
	if strings.Contains(defRaw, "--auth-anonymous-get") {
		t.Fatalf("default standalone install must not enable --auth-anonymous-get:\n%s", defRaw)
	}
	defPeers := networkPolicyFrom(t, defRaw)
	if len(defPeers) != 1 || !hasPodPeer(defPeers, map[string]string{"app.kubernetes.io/name": "console", "app.kubernetes.io/instance": "console"}) {
		t.Fatalf("default NetworkPolicy peers = %#v, want console only", defPeers)
	}
	sec := findDocByKind(decodeYAMLDocs(t, defRaw), "Secret")
	secMeta := sec["metadata"].(map[string]any)
	secAnns := secMeta["annotations"].(map[string]any)
	secData := sec["stringData"].(map[string]any)
	sumBytes := sha256.Sum256([]byte(secData["password"].(string)))
	if got := secAnns["console.modelsphere.dev/initial-password-sha256"]; got != hex.EncodeToString(sumBytes[:]) {
		t.Fatalf("initial-password-sha256 = %v, want sha256 of generated password", got)
	}

	// Online stackManager (no seedImage) and online bundled swiss both keep GET authenticated and admit only Console.
	for _, tc := range []struct {
		name string
		args []string
	}{
		{name: "online stackManager", args: []string{"--set", "stackManager.enabled=true"}},
		{name: "online bundled swiss", args: []string{"--set", "swiss.enabled=true", "--set", "swiss.rbac.namespaces={models}"}},
	} {
		raw, err := helmTemplate(t, append(tc.args, "--show-only", "templates/chartmuseum.yaml")...)
		if err != nil {
			t.Fatalf("%s chartmuseum template: %v\n%s", tc.name, err, raw)
		}
		if strings.Contains(raw, "--auth-anonymous-get") {
			t.Fatalf("%s must not enable --auth-anonymous-get:\n%s", tc.name, raw)
		}
		if peers := networkPolicyFrom(t, raw); len(peers) != 1 || !hasPodPeer(peers, map[string]string{"app.kubernetes.io/name": "console", "app.kubernetes.io/instance": "console"}) {
			t.Fatalf("%s NetworkPolicy peers = %#v, want console only", tc.name, peers)
		}
	}

	// Seeded offline stackManager auto-enables anonymous GET (writes stay Basic-Auth protected) and admits the stackops swiss release.
	seededRaw, err := helmTemplate(t,
		"--set", "stackManager.enabled=true",
		"--set", "chartmuseum.seedImage=4pdosc/modelsphere-charts:0.3.2",
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("seeded stackManager chartmuseum template: %v\n%s", err, seededRaw)
	}
	for _, want := range []string{"--auth-anonymous-get", "BASIC_AUTH_USER", "BASIC_AUTH_PASS"} {
		if !strings.Contains(seededRaw, want) {
			t.Fatalf("seeded stackManager chartmuseum missing %q:\n%s", want, seededRaw)
		}
	}
	seededPeers := networkPolicyFrom(t, seededRaw)
	if len(seededPeers) != 2 || !hasPodPeer(seededPeers, map[string]string{"app.kubernetes.io/name": "swiss", "app.kubernetes.io/instance": "swiss"}) {
		t.Fatalf("seeded stackManager NetworkPolicy peers = %#v, want console + swiss", seededPeers)
	}

	// Explicit anonymousGet=false overrides seeded stackManager auto-enable and drops the auto-added swiss peer.
	smStrict, err := helmTemplate(t,
		"--set", "stackManager.enabled=true",
		"--set", "chartmuseum.seedImage=4pdosc/modelsphere-charts:0.3.2",
		"--set", "chartmuseum.auth.anonymousGet=false",
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("seeded stackManager strict chartmuseum template: %v\n%s", err, smStrict)
	}
	if strings.Contains(smStrict, "--auth-anonymous-get") {
		t.Fatalf("explicit anonymousGet=false must omit --auth-anonymous-get:\n%s", smStrict)
	}
	if strictPeers := networkPolicyFrom(t, smStrict); len(strictPeers) != 1 {
		t.Fatalf("explicit anonymousGet=false NetworkPolicy peers = %#v, want console only", strictPeers)
	}

	// Bundled swiss admits swiss.selectorLabels (honoring nameOverride) only when anonymousGet=true is explicitly opted in.
	bundledRaw, err := helmTemplate(t,
		"--set", "swiss.enabled=true",
		"--set", "swiss.rbac.namespaces={models}",
		"--set", "swiss.nameOverride=my-swiss",
		"--set", "chartmuseum.auth.anonymousGet=true",
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("bundled swiss chartmuseum template: %v\n%s", err, bundledRaw)
	}
	if !strings.Contains(bundledRaw, "--auth-anonymous-get") {
		t.Fatalf("bundled swiss with anonymousGet=true must enable --auth-anonymous-get:\n%s", bundledRaw)
	}
	bundledPeers := networkPolicyFrom(t, bundledRaw)
	if len(bundledPeers) != 2 || !hasPodPeer(bundledPeers, map[string]string{"app.kubernetes.io/name": "my-swiss", "app.kubernetes.io/instance": "console"}) {
		t.Fatalf("bundled swiss NetworkPolicy peers = %#v, want console + my-swiss", bundledPeers)
	}

	// Both bundled swiss and stackManager with anonymousGet=true admits both distinct instances without duplicating console.
	bothRaw, err := helmTemplate(t,
		"--set", "stackManager.enabled=true",
		"--set", "swiss.enabled=true",
		"--set", "swiss.rbac.namespaces={models}",
		"--set", "chartmuseum.auth.anonymousGet=true",
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("bundled+stackManager chartmuseum template: %v\n%s", err, bothRaw)
	}
	if bothPeers := networkPolicyFrom(t, bothRaw); len(bothPeers) != 3 {
		t.Fatalf("bundled+stackManager NetworkPolicy peers = %#v, want 3 distinct peers", bothPeers)
	}

	// Explicit anonymousGet=true and additionalFrom support an external cross-namespace swissd.
	extRaw, err := helmTemplate(t,
		"--set", "chartmuseum.auth.anonymousGet=true",
		"--set-json", `chartmuseum.networkPolicy.additionalFrom=[{"namespaceSelector":{"matchLabels":{"kubernetes.io/metadata.name":"swiss-system"}},"podSelector":{"matchLabels":{"app.kubernetes.io/name":"swiss"}}}]`,
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("external additionalFrom chartmuseum template: %v\n%s", err, extRaw)
	}
	if !strings.Contains(extRaw, "--auth-anonymous-get") {
		t.Fatalf("explicit anonymousGet=true must add --auth-anonymous-get:\n%s", extRaw)
	}
	extPeers := networkPolicyFrom(t, extRaw)
	if len(extPeers) != 2 {
		t.Fatalf("additionalFrom NetworkPolicy peers = %#v, want 2 peers", extPeers)
	}
	nsSel, _ := extPeers[1]["namespaceSelector"].(map[string]any)
	nsLabels, _ := nsSel["matchLabels"].(map[string]any)
	if nsLabels["kubernetes.io/metadata.name"] != "swiss-system" || !hasPodPeer(extPeers[1:2], map[string]string{"app.kubernetes.io/name": "swiss"}) {
		t.Fatalf("additionalFrom peer rendered unexpectedly: %#v", extPeers[1])
	}

	// auth.enabled=false admits swiss only when seeded (or anonymousGet=true), keeping online installs console-only.
	noAuthOnline, err := helmTemplate(t,
		"--set", "chartmuseum.auth.enabled=false",
		"--set", "stackManager.enabled=true",
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("auth disabled online chartmuseum template: %v\n%s", err, noAuthOnline)
	}
	for _, forbidden := range []string{"kind: Secret", "BASIC_AUTH_USER", "--auth-anonymous-get"} {
		if strings.Contains(noAuthOnline, forbidden) {
			t.Fatalf("auth.enabled=false must omit %q:\n%s", forbidden, noAuthOnline)
		}
	}
	if len(networkPolicyFrom(t, noAuthOnline)) != 1 {
		t.Fatalf("auth.enabled=false on online stackManager must admit console only")
	}
	noAuthSeeded, err := helmTemplate(t,
		"--set", "chartmuseum.auth.enabled=false",
		"--set", "stackManager.enabled=true",
		"--set", "chartmuseum.seedImage=4pdosc/modelsphere-charts:0.3.2",
		"--show-only", "templates/chartmuseum.yaml",
	)
	if err != nil {
		t.Fatalf("auth disabled seeded chartmuseum template: %v\n%s", err, noAuthSeeded)
	}
	if len(networkPolicyFrom(t, noAuthSeeded)) != 2 {
		t.Fatalf("auth.enabled=false on seeded stackManager must admit swiss")
	}

	// Both Deployments share a deterministic checksum that rolls together on username/password changes.
	cmDef1, cmOK1, conDef1, conOK1 := renderChartMuseumChecksums(t)
	cmDef2, cmOK2, conDef2, conOK2 := renderChartMuseumChecksums(t)
	if !cmOK1 || !conOK1 || !cmOK2 || !conOK2 || cmDef1 == "" || cmDef1 != conDef1 || cmDef1 != cmDef2 || conDef1 != conDef2 {
		t.Fatalf("default checksums must be non-empty, equal, and deterministic: run1=(%q,%q) run2=(%q,%q)", cmDef1, conDef1, cmDef2, conDef2)
	}

	cmUser, ok1, conUser, ok2 := renderChartMuseumChecksums(t, "--set", "chartmuseum.auth.username=ops")
	if !ok1 || !ok2 || cmUser != conUser || cmUser == cmDef1 {
		t.Fatalf("username change must roll both Deployments identically: got (%q,%q), default=%q", cmUser, conUser, cmDef1)
	}

	cmPassA, ok1, conPassA, ok2 := renderChartMuseumChecksums(t, "--set", "chartmuseum.auth.password=secret-a")
	if !ok1 || !ok2 || cmPassA != conPassA || cmPassA == cmDef1 {
		t.Fatalf("password change must roll both Deployments identically: got (%q,%q), default=%q", cmPassA, conPassA, cmDef1)
	}
	cmPassARaw, err := helmTemplate(t, "--set", "chartmuseum.auth.password=secret-a", "--show-only", "templates/chartmuseum.yaml")
	if err != nil {
		t.Fatalf("explicit password chartmuseum template: %v\n%s", err, cmPassARaw)
	}
	if strings.Contains(cmPassARaw, "initial-password-sha256") {
		t.Fatalf("explicit password must not set initial-password-sha256 annotation:\n%s", cmPassARaw)
	}

	cmInitLiteral, ok1, conInitLiteral, ok2 := renderChartMuseumChecksums(t, "--set", "chartmuseum.auth.password=initial")
	if !ok1 || !ok2 || cmInitLiteral != conInitLiteral || cmInitLiteral == cmDef1 {
		t.Fatalf("literal password 'initial' must not collide with generated sentinel: got (%q,%q), default=%q", cmInitLiteral, conInitLiteral, cmDef1)
	}

	cmPassB, ok1, conPassB, ok2 := renderChartMuseumChecksums(t, "--set", "chartmuseum.auth.password=secret-b")
	if !ok1 || !ok2 || cmPassB != conPassB || cmPassB == cmPassA {
		t.Fatalf("subsequent password change must roll both Deployments identically: got (%q,%q), prev=%q", cmPassB, conPassB, cmPassA)
	}

	cmNum, ok1, conNum, ok2 := renderChartMuseumChecksums(t, "--set", "chartmuseum.auth.password=123456")
	if !ok1 || !ok2 || cmNum != conNum {
		t.Fatalf("numeric password must render matching checksums: got (%q,%q)", cmNum, conNum)
	}

	if _, ok1, _, ok2 := renderChartMuseumChecksums(t, "--set", "chartmuseum.auth.existingSecret=custom-cm-secret"); ok1 || ok2 {
		t.Fatalf("existingSecret must omit checksum/chartmuseum-auth (cm=%v console=%v)", ok1, ok2)
	}
	if _, ok1, _, ok2 := renderChartMuseumChecksums(t, "--set", "chartmuseum.auth.enabled=false"); ok1 || ok2 {
		t.Fatalf("auth.enabled=false must omit checksum/chartmuseum-auth (cm=%v console=%v)", ok1, ok2)
	}
}
