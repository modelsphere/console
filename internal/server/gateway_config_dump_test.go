package server

import (
	"encoding/json"
	"strings"
	"testing"
)

const dumpRouteName = "models/llm-fleet-fast"
const dumpOrigin = "http://gateway.higress-system.svc:80"
const dumpRule = `{"_match_route_":["models/llm-fleet-fast"],"allow":["c1"]}`
const dumpConsumer = `{"name":"c1","credentials":["Bearer fixture-key"],"keys":["Authorization"],"in_header":true}`
const dumpPlugin = `{"consumers":[` + dumpConsumer + `],"_rules_":[` + dumpRule + `]}`
const routeRecord = `{"name":"models/llm-fleet-fast","match":{"prefix":"/","headers":[{"name":"x-higress-llm-model","string_match":{"exact":"fast-model"}}]},"route":{"cluster":"outbound|80||fallback"}}`
const discoveryFilter = `{"name":"extensions.istio.io/wasmplugin/higress-system.key-auth","config_discovery":{"config_source":{"ads":{}},"type_urls":["type.googleapis.com/envoy.extensions.filters.http.wasm.v3.Wasm"]}}`

func dumpFixture(t *testing.T, plugin string, typed bool) string {
	t.Helper()
	cfg, err := json.Marshal(plugin)
	if err != nil {
		t.Fatal(err)
	}
	payload := `"config":{"name":"higress-system.key-auth","configuration":{"@type":"type.googleapis.com/google.protobuf.StringValue","value":` + string(cfg) + `}}`
	wasm := "type.googleapis.com/envoy.extensions.filters.http.wasm.v3.Wasm"
	extension := `{"@type":"` + wasm + `",` + payload + `}`
	if typed {
		extension = `{"@type":"type.googleapis.com/udpa.type.v1.TypedStruct","type_url":"` + wasm + `","value":{` + payload + `}}`
	}
	ecds := `{"@type":"type.googleapis.com/envoy.admin.v3.EcdsConfigDump","ecds_filters":[{"ecds_filter":{"@type":"type.googleapis.com/envoy.config.core.v3.TypedExtensionConfig","name":"unrelated","typed_config":{"config":{"configuration":{"value":{"not":"a string"}}}}}},{"ecds_filter":{"@type":"type.googleapis.com/envoy.config.core.v3.TypedExtensionConfig","name":"extensions.istio.io/wasmplugin/higress-system.key-auth","typed_config":` + extension + `}}]}`
	lds := `{"@type":"type.googleapis.com/envoy.admin.v3.ListenersConfigDump","dynamic_listeners":[{"active_state":{"listener":{"@type":"type.googleapis.com/envoy.config.listener.v3.Listener","address":{"socket_address":{"address":"0.0.0.0","port_value":8080}},"filter_chains":[{"filters":[{"name":"envoy.filters.network.http_connection_manager","typed_config":{"@type":"type.googleapis.com/envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager","rds":{"route_config_name":"http.8080"},"http_filters":[` + discoveryFilter + `,{"name":"envoy.filters.http.router"}]}}]}]}}}]}`
	rds := `{"@type":"type.googleapis.com/envoy.admin.v3.RoutesConfigDump","dynamic_route_configs":[{"route_config":{"@type":"type.googleapis.com/envoy.config.route.v3.RouteConfiguration","name":"http.8080","virtual_hosts":[{"domains":["*"],"routes":[` + routeRecord + `]}]}}]}`
	return `{"configs":[` + rds + "," + lds + "," + ecds + `]}`
}

func TestGatewayConfigDumpOnlyConfirmsServingChain(t *testing.T) {
	for _, typed := range []bool{false, true} {
		raw := dumpFixture(t, dumpPlugin, typed)
		cfg, err := parseGatewayDump([]byte(raw), "higress-system", 8080, dumpOrigin)
		if err != nil || !cfg.confirms("c1", "fixture-key", dumpRouteName, "fast-model") {
			t.Fatalf("active plugin (typed=%t) did not confirm: %v", typed, err)
		}
		if cfg.confirms("c1", "different", dumpRouteName, "fast-model") || cfg.confirms("c1", "fixture-key", "llm-fleet-fast", "fast-model") {
			t.Fatal("wrong key or unqualified route confirmed")
		}
	}

	for _, test := range []struct{ name, old, new string }{
		{"wrong-port", `"port_value":8080`, `"port_value":8081`},
		{"loopback-only", `"address":"0.0.0.0"`, `"address":"127.0.0.1"`},
		{"unbound-listener", `"address":{"socket_address"`, `"bind_to_port":false,"address":{"socket_address"`},
		{"warming-only", `"active_state"`, `"warming_state"`},
		{"rds-not-used", `"route_config_name":"http.8080"`, `"route_config_name":"another-listener"`},
		{"detached-auth", discoveryFilter, `{"name":"envoy.filters.http.unrelated"}`},
		{"disabled-auth", discoveryFilter, strings.Replace(discoveryFilter, `"config_discovery"`, `"disabled":true,"config_discovery"`, 1)},
		{"wrong-target-extension", `"name":"extensions.istio.io/wasmplugin/higress-system.key-auth","typed_config"`, `"name":"another.key-auth","typed_config"`},
		{"wrong-Wasm-instance", `"config":{"name":"higress-system.key-auth"`, `"config":{"name":"another.key-auth"`},
		{"invalid-key-config", `"@type":"type.googleapis.com/google.protobuf.StringValue"`, `"@type":"type.googleapis.com/google.protobuf.Struct"`},
		{"fail-open-plugin", `"name":"higress-system.key-auth","configuration"`, `"name":"higress-system.key-auth","fail_open":true,"configuration"`},
		{"route-on-other-vhost", `"domains":["*"],"routes"`, `"domains":["other.example"],"routes"`},
		{"more-specific-vhost", `"virtual_hosts":[`, `"virtual_hosts":[{"domains":["gateway.higress-system.svc","gateway.higress-system.svc:80"],"routes":[]},`},
		{"route-shadowed", `"routes":[`, `"routes":[{"name":"elsewhere","match":{"prefix":"/"},"route":{"cluster":"x"}},`},
		{"route-override", routeRecord, strings.Replace(routeRecord, `"match":`, `"typed_per_filter_config":{"extensions.istio.io/wasmplugin/higress-system.key-auth":{}},"match":`, 1)},
		{"no-upstream", `"route":{"cluster":"outbound|80||fallback"}`, `"direct_response":{"status":200}`},
		{"partial-sampling", `"match":{"prefix":"/"`, `"match":{"runtime_fraction":{},"prefix":"/"`},
		{"negated-model", `"string_match":{"exact":"fast-model"}`, `"invert_match":true,"string_match":{"exact":"fast-model"}`},
	} {
		t.Run(test.name, func(t *testing.T) {
			orig := dumpFixture(t, dumpPlugin, false)
			raw := strings.Replace(orig, test.old, test.new, 1)
			if raw == orig {
				t.Fatal("fixture edit failed")
			}
			cfg, err := parseGatewayDump([]byte(raw), "higress-system", 8080, dumpOrigin)
			if err == nil && cfg.confirms("c1", "fixture-key", dumpRouteName, "fast-model") {
				t.Fatal("accepted unsupported or unrelated configuration")
			}
		})
	}
}

func TestGatewayConfigDumpWithdrawalsAndMixedReplicas(t *testing.T) {
	current, err := parseGatewayDump([]byte(dumpFixture(t, dumpPlugin, false)), "higress-system", 8080, dumpOrigin)
	if err != nil {
		t.Fatal(err)
	}
	removed, err := parseGatewayDump([]byte(dumpFixture(t, `{"consumers":[],"_rules_":[]}`, false)), "higress-system", 8080, dumpOrigin)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for _, c := range []gatewayReplicaConfig{current, removed, current} {
		if c.confirms("c1", "fixture-key", dumpRouteName, "fast-model") {
			count++
		}
	}
	if count != 2 {
		t.Fatal("mixed deployment should confirm only two replicas")
	}
	if _, ok := removed.consumers["c1"]; ok {
		t.Fatal("withdrawn credential still present")
	}
	for _, plugin := range []string{
		strings.Replace(dumpPlugin, dumpRule, `{"_match_domain_":["*"],"allow":[]},`+dumpRule, 1),
		strings.Replace(dumpPlugin, dumpRule, `{"_match_route_":["models/llm-fleet-fast"],"allow":[]},`+dumpRule, 1),
		strings.Replace(dumpPlugin, dumpRule, `{"_match_route_":["models/llm-fleet-fast"],"_disable_":true,"allow":["c1"]}`, 1),
		strings.Replace(dumpPlugin, dumpConsumer, dumpConsumer+","+strings.Replace(dumpConsumer, "c1", "c2", 1), 1),
	} {
		cfg, err := parseGatewayDump([]byte(dumpFixture(t, plugin, false)), "higress-system", 8080, dumpOrigin)
		if err == nil && cfg.confirms("c1", "fixture-key", dumpRouteName, "fast-model") {
			t.Fatal("accepted ambiguous credentials or ineffective route allow")
		}
	}
}

// The port, scoped key, discovery names, filter order and four routes follow a
// Higress 2.2.8 config dump. Credentials and cluster addresses are synthetic.
func higress228Fixture(t *testing.T) string {
	t.Helper()
	const modelName = "extensions.istio.io/wasmplugin/higress-system.model-router"
	const modelWasm = `{"ecds_filter":{"@type":"type.googleapis.com/envoy.config.core.v3.TypedExtensionConfig","name":"` + modelName + `","typed_config":{"@type":"type.googleapis.com/envoy.extensions.filters.http.wasm.v3.Wasm","config":{"name":"higress-system.model-router","fail_open":true,"configuration":{"@type":"type.googleapis.com/google.protobuf.StringValue","value":"{\"modelToHeader\":\"x-higress-llm-model\"}"}}}}}`
	const scope = `{"@type":"type.googleapis.com/envoy.admin.v3.ScopedRoutesConfigDump","dynamic_scoped_route_configs":[{"name":"scoped-route","scoped_route_configs":[{"@type":"type.googleapis.com/envoy.config.route.v3.ScopedRouteConfiguration","name":"80.*","route_configuration_name":"higress-rds-80.*","key":{"fragments":[{"string_key":"80"},{"string_key":"*"}]}}]}]}`
	const hcmScope = `"scoped_routes":{"name":"scoped-route","scope_key_builder":{"fragments":[{"local_port_value_extractor":{}},{"host_value_extractor":{}}]},"rds_config_source":{"ads":{}},"scoped_rds":{"scoped_rds_config_source":{"ads":{}}}}`
	const strip = `{"name":"modelsphere.strip-caller-headers","typed_config":{"@type":"type.googleapis.com/envoy.extensions.filters.http.header_mutation.v3.HeaderMutation","mutations":{"request_mutations":[{"remove":"x-mse-consumer"},{"remove":"x-higress-llm-fleet"},{"remove":"x-higress-requested-model"},{"remove":"x-higress-llm-model"}]}}}`
	native := func(name, kind string) string {
		return `{"name":"envoy.filters.http.` + name + `","typed_config":{"@type":"type.googleapis.com/envoy.extensions.filters.http.` + kind + `"}}`
	}
	plugin := strings.Replace(dumpPlugin, dumpRule, strings.Join([]string{
		`{"_match_route_":["models/llm-fleet-eval"],"allow":["c1"]}`,
		`{"_match_route_":["models/llm-fleet-eval-bound"],"allow":[]}`, dumpRule,
		`{"_match_route_":["models/llm-fleet-fast-bound"],"allow":[]}`}, ","), 1)
	raw := dumpFixture(t, plugin, false)
	const wasmType = "type.googleapis.com/envoy.extensions.filters.http.wasm.v3.Wasm"
	wasmFilter := func(name string) string {
		return `{"name":"` + name + `","config_discovery":{"config_source":{"ads":{}},"type_urls":["` + wasmType + `","type.googleapis.com/envoy.extensions.filters.http.rbac.v3.RBAC"]}}`
	}
	ai := "extensions.istio.io/wasmplugin/higress-system.ai-backend-router"
	aiWasm := strings.NewReplacer("higress-system.model-router", "higress-system.ai-backend-router", `{\"modelToHeader\":\"x-higress-llm-model\"}`, `{\"_rules_\":[]}`).Replace(modelWasm)
	chain := strings.Join([]string{strip, native("custom_response", "custom_response.v3.CustomResponse"), native("compressor", "compressor.v3.Compressor"), native("cors", "cors.v3.Cors"), wasmFilter(modelName), wasmFilter("extensions.istio.io/wasmplugin/higress-system.key-auth"), native("rbac", "rbac.v3.RBAC"), native("local_ratelimit", "local_ratelimit.v3.LocalRateLimit"), wasmFilter(ai), native("fault", "fault.v3.HTTPFault"), native("router", "router.v3.Router")}, ",")
	direct := strings.Replace(routeRecord, `"prefix":"/","headers"`, `"prefix":"/","case_sensitive":true,"headers"`, 1)
	eval := strings.NewReplacer("llm-fleet-fast", "llm-fleet-eval", "fast-model", "eval").Replace(direct)
	bound := func(s, n string) string {
		return strings.NewReplacer("llm-fleet-"+n+"\"", "llm-fleet-"+n+"-bound\"", "x-higress-llm-model", "x-higress-llm-fleet", `"exact":"fast-model"`, `"exact":"models/fast"`, `"exact":"eval"`, `"exact":"models/eval"`).Replace(s)
	}
	return strings.NewReplacer(
		`{"configs":[`, `{"configs":[`+scope+",",
		`"ecds_filters":[`, `"ecds_filters":[`+modelWasm+","+aiWasm+",",
		`"port_value":8080`, `"port_value":80`,
		`"rds":{"route_config_name":"http.8080"}`, hcmScope,
		`"name":"http.8080"`, `"name":"higress-rds-80.*"`,
		discoveryFilter+`,{"name":"envoy.filters.http.router"}`, chain,
		routeRecord, strings.Join([]string{eval, bound(eval, "eval"), direct, bound(direct, "fast")}, ","),
	).Replace(raw)
}

func TestHigress228ScopedFleetRoutes(t *testing.T) {
	raw := higress228Fixture(t)
	cfg, err := parseGatewayDump([]byte(raw), "higress-system", 80, dumpOrigin)
	if err != nil || !cfg.confirms("c1", "fixture-key", dumpRouteName, "fast-model") || !cfg.confirms("c1", "fixture-key", "models/llm-fleet-eval", "eval") {
		t.Fatalf("serving scoped route and later direct route were not confirmed: %v", err)
	}
	const beforeKey = `{"name":"extensions.istio.io/wasmplugin/higress-system.key-auth","config_discovery"`
	const unknownFilter = `{"name":"unapproved.writer","typed_config":{}},`
	for _, tc := range []struct{ name, old, new string }{
		{"unprefixed-ecds", `"name":"extensions.istio.io/wasmplugin/higress-system.key-auth","typed_config"`, `"name":"higress-system.key-auth","typed_config"`},
		{"aliased-hcm", beforeKey, `{"name":"extensions.istio.io/wasmplugin/other.higress-system.key-auth","config_discovery"`},
		{"bare-hcm", beforeKey, `{"name":"higress-system.key-auth","config_discovery"`},
		{"wrong-scope-listener-port", `"string_key":"80"`, `"string_key":"443"`},
		{"wrong-scope-host", `"string_key":"*"`, `"string_key":"unreachable.example"`},
		{"ambiguous-authority-port", `"string_key":"*"`, `"string_key":"gateway.higress-system.svc:80"`},
		{"wrong-key-builder", `"host_value_extractor":{}`, `"header_value_extractor":{}`},
		{"wrong-srds", `"name":"scoped-route","scoped_route_configs"`, `"name":"other","scoped_route_configs"`},
		{"unrelated-rds", `"route_configuration_name":"higress-rds-80.*"`, `"route_configuration_name":"somewhere-else"`},
		{"unknown-filter-before-key-auth", beforeKey, unknownFilter + beforeKey},
		{"unknown-filter-after-key-auth", `{"name":"envoy.filters.http.rbac","typed_config"`, unknownFilter + `{"name":"envoy.filters.http.rbac","typed_config"`},
		{"header-not-stripped", `{"remove":"x-higress-llm-fleet"}`, `{"remove":"x-unrelated"}`},
		{"router-could-select-fleet", `modelToHeader\":\"x-higress-llm-model`, `modelToHeader\":\"x-higress-llm-fleet`},
		{"negated-bound-header", `"name":"x-higress-llm-fleet","string_match"`, `"name":"x-higress-llm-fleet","invert_match":true,"string_match"`},
		{"bare-earlier-wildcard", `"routes":[`, `"routes":[{"name":"catch","match":{"prefix":"/"},"route":{"cluster":"other"}},`},
	} {
		t.Run(tc.name, func(t *testing.T) {
			changed := strings.Replace(raw, tc.old, tc.new, 1)
			if changed == raw {
				t.Fatal("fixture mutation missed")
			}
			cfg, err := parseGatewayDump([]byte(changed), "higress-system", 80, dumpOrigin)
			if err == nil && cfg.confirms("c1", "fixture-key", dumpRouteName, "fast-model") {
				t.Fatal("unexpected confirmation")
			}
		})
	}
}
