package server

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strconv"
	"strings"
)

// Only hashes leave the config parser. The dump can contain every gateway credential.
type gatewayReplicaConfig struct {
	podSet    string
	consumers map[string][32]byte
	routes    map[string]map[string]bool // Higress route name -> exact model match
	allows    map[string][]string
}

func (c gatewayReplicaConfig) confirms(consumer, credential, route, model string) bool {
	hash, ok := c.consumers[consumer]
	return ok && hash == sha256.Sum256([]byte("Bearer "+credential)) && c.routes[route][model] && slices.Contains(c.allows[route], consumer)
}

const envoyType = "type.googleapis.com/"
const wasmResourcePrefix = "extensions.istio.io/wasmplugin/"

type envoyHeaderMatch struct {
	Name   string
	Exact  string `json:"exact_match"`
	String struct {
		Exact      string
		IgnoreCase bool `json:"ignore_case"`
	} `json:"string_match"`
	Invert              bool `json:"invert_match"`
	TreatMissingAsEmpty bool `json:"treat_missing_header_as_empty"`
}

func parseGatewayDump(raw []byte, namespace string, targetPort uint32, gatewayURL string) (gatewayReplicaConfig, error) {
	empty := gatewayReplicaConfig{}
	out := gatewayReplicaConfig{consumers: map[string][32]byte{}, routes: map[string]map[string]bool{}, allows: map[string][]string{}}
	origin, err := url.Parse(gatewayURL)
	if err != nil || origin.Hostname() == "" || namespace == "" || targetPort == 0 {
		return empty, errors.New("unknown gateway endpoint")
	}
	var dump struct{ Configs []json.RawMessage }
	if json.Unmarshal(raw, &dump) != nil {
		return empty, errors.New("invalid Envoy config dump")
	}
	sections := map[string]json.RawMessage{}
	for _, item := range dump.Configs {
		var s struct {
			Type string `json:"@type"`
		}
		if json.Unmarshal(item, &s) != nil {
			return empty, errors.New("invalid Envoy config section")
		}
		switch s.Type {
		case envoyType + "envoy.admin.v3.EcdsConfigDump", envoyType + "envoy.admin.v3.ListenersConfigDump", envoyType + "envoy.admin.v3.RoutesConfigDump", envoyType + "envoy.admin.v3.ScopedRoutesConfigDump":
			if sections[s.Type] != nil {
				return empty, errors.New("ambiguous Envoy config dump")
			}
			sections[s.Type] = item
		}
	}
	instance := namespace + ".key-auth"
	plugin := wasmResourcePrefix + instance
	ecds := sections[envoyType+"envoy.admin.v3.EcdsConfigDump"]
	keyConfig, err := wasmConfiguration(ecds, instance, true)
	if err != nil {
		return empty, err
	}
	if err := out.readKeyAuth(keyConfig); err != nil {
		return empty, err
	}
	modelConfig, modelErr := wasmConfiguration(ecds, namespace+".model-router", false)
	var modelFields map[string]string
	safeModelRouter := modelErr == nil && json.Unmarshal([]byte(modelConfig), &modelFields) == nil && len(modelFields) == 1 && modelFields["modelToHeader"] == "x-higress-llm-model"
	rds, noFleetHeader, err := gatewayListenerRDS(sections[envoyType+"envoy.admin.v3.ListenersConfigDump"], sections[envoyType+"envoy.admin.v3.ScopedRoutesConfigDump"], plugin, targetPort, origin, safeModelRouter, ecds)
	if err != nil {
		return empty, err
	}
	if err := out.readGatewayRoutes(sections[envoyType+"envoy.admin.v3.RoutesConfigDump"], rds, plugin, origin, noFleetHeader); err != nil {
		return empty, err
	}
	return out, nil
}

type envoyDumpState struct {
	Error  json.RawMessage `json:"error_state"`
	Status string          `json:"client_status"`
}

func (s envoyDumpState) accepted() bool {
	return s.Error == nil && (s.Status == "" || s.Status == "UNKNOWN" || s.Status == "ACKED")
}

func wasmConfiguration(raw json.RawMessage, instance string, failClosed bool) (string, error) {
	name := wasmResourcePrefix + instance
	var ecds struct {
		Filters []struct {
			envoyDumpState
			Filter struct {
				Type  string `json:"@type"`
				Name  string
				Typed json.RawMessage `json:"typed_config"`
			} `json:"ecds_filter"`
		} `json:"ecds_filters"`
	}
	if json.Unmarshal(raw, &ecds) != nil {
		return "", errors.New("invalid Envoy ECDS section")
	}
	var configValue string
	found := false
	for _, f := range ecds.Filters {
		if f.Filter.Name != name {
			continue
		}
		if found || !f.accepted() || f.Filter.Type != envoyType+"envoy.config.core.v3.TypedExtensionConfig" {
			return "", errors.New("ambiguous or rejected key-auth extension")
		}
		wasm := envoyType + "envoy.extensions.filters.http.wasm.v3.Wasm"
		var any struct {
			Type  string `json:"@type"`
			URL   string `json:"type_url"`
			Value json.RawMessage
		}
		if json.Unmarshal(f.Filter.Typed, &any) != nil {
			return "", errors.New("invalid key-auth extension type")
		}
		config := f.Filter.Typed
		switch any.Type {
		case wasm:
		case envoyType + "udpa.type.v1.TypedStruct", envoyType + "xds.type.v3.TypedStruct":
			if any.URL != wasm {
				return "", errors.New("unsupported key-auth extension type")
			}
			config = any.Value
		default:
			return "", errors.New("unsupported key-auth extension type")
		}
		// Higress' Istio control plane wraps plugin JSON in a protobuf StringValue.
		var p struct {
			Config struct {
				Name          string
				FailOpen      bool   `json:"fail_open"`
				FailurePolicy string `json:"failure_policy"`
				Configuration struct {
					Type  string `json:"@type"`
					Value string
				}
			}
		}
		if json.Unmarshal(config, &p) != nil || p.Config.Name != instance || (failClosed && (p.Config.FailOpen || (p.Config.FailurePolicy != "" && p.Config.FailurePolicy != "FAIL_CLOSED"))) || p.Config.Configuration.Type != envoyType+"google.protobuf.StringValue" {
			return "", errors.New("unsupported key-auth plugin configuration")
		}
		configValue = p.Config.Configuration.Value
		found = true
	}
	if !found {
		return "", errors.New("active Higress plugin configuration is unavailable")
	}
	return configValue, nil
}

type envoyHTTPFilter struct {
	Name      string
	Disabled  bool
	Typed     json.RawMessage `json:"typed_config"`
	Discovery *struct {
		Types   []string        `json:"type_urls"`
		Default json.RawMessage `json:"default_config"`
	} `json:"config_discovery"`
}

type envoyChain struct {
	Filters []struct {
		Name  string
		Typed json.RawMessage `json:"typed_config"`
	}
}
type envoyListener struct {
	Type    string `json:"@type"`
	Bind    *bool  `json:"bind_to_port"`
	Address struct {
		Socket struct {
			Address string
			Port    uint32 `json:"port_value"`
		} `json:"socket_address"`
	}
	Chains  []envoyChain `json:"filter_chains"`
	Default *envoyChain  `json:"default_filter_chain"`
}

func gatewayListenerRDS(raw, scoped json.RawMessage, plugin string, port uint32, origin *url.URL, safeModelRouter bool, ecds json.RawMessage) (string, bool, error) {
	var lds struct {
		Dynamic []struct {
			envoyDumpState
			Active *struct{ Listener envoyListener } `json:"active_state"`
		} `json:"dynamic_listeners"`
		Static []struct{ Listener envoyListener } `json:"static_listeners"`
	}
	if json.Unmarshal(raw, &lds) != nil {
		return "", false, errors.New("invalid Envoy LDS section")
	}
	selected := ""
	noFleetHeader := true
	check := func(l envoyListener) error {
		if l.Address.Socket.Port != port {
			return nil
		}
		if (l.Bind != nil && !*l.Bind) || (l.Address.Socket.Address != "0.0.0.0" && l.Address.Socket.Address != "::") {
			return errors.New("gateway listener does not bind the serving wildcard address")
		}
		if l.Type != envoyType+"envoy.config.listener.v3.Listener" {
			return errors.New("unknown gateway listener type")
		}
		chains := l.Chains
		if l.Default != nil {
			chains = append(chains, *l.Default)
		}
		if len(chains) == 0 {
			return errors.New("missing gateway filter chains")
		}
		for _, chain := range chains {
			rds := ""
			for _, nf := range chain.Filters {
				if nf.Name != "envoy.filters.network.http_connection_manager" {
					continue
				}
				var hcm struct {
					Type string `json:"@type"`
					RDS  struct {
						Name string `json:"route_config_name"`
					}
					Scoped  json.RawMessage   `json:"scoped_routes"`
					Filters []envoyHTTPFilter `json:"http_filters"`
				}
				if rds != "" || json.Unmarshal(nf.Typed, &hcm) != nil || hcm.Type != envoyType+"envoy.extensions.filters.network.http_connection_manager.v3.HttpConnectionManager" {
					return errors.New("unknown gateway connection manager")
				}
				if hcm.Scoped != nil {
					if hcm.RDS.Name != "" {
						return errors.New("ambiguous scoped route declaration")
					}
					var e error
					hcm.RDS.Name, e = scopedRouteName(hcm.Scoped, scoped, port, origin)
					if e != nil {
						return e
					}
				}
				if hcm.RDS.Name == "" {
					return errors.New("missing serving route configuration")
				}
				noFleetHeader = noFleetHeader && fleetHeaderAbsent(hcm.Filters, plugin, safeModelRouter, ecds)
				auth, router := false, false
				for _, filter := range hcm.Filters {
					switch filter.Name {
					case plugin:
						if auth || router || filter.Disabled || filter.Discovery == nil || filter.Discovery.Default != nil || !slices.Contains(filter.Discovery.Types, envoyType+"envoy.extensions.filters.http.wasm.v3.Wasm") {
							return errors.New("key-auth is not active in the serving listener")
						}
						auth = true
					case "envoy.filters.http.router":
						router = !filter.Disabled
					}
				}
				if !auth || !router {
					return errors.New("serving listener has no active key-auth and router")
				}
				rds = hcm.RDS.Name
			}
			if rds == "" || (selected != "" && selected != rds) {
				return errors.New("ambiguous gateway listener route configuration")
			}
			selected = rds
		}
		return nil
	}
	for _, e := range lds.Dynamic {
		if e.Active == nil {
			continue
		}
		if e.Active.Listener.Address.Socket.Port == port && !e.accepted() {
			return "", false, errors.New("gateway listener update not accepted")
		}
		if err := check(e.Active.Listener); err != nil {
			return "", false, err
		}
	}
	for _, e := range lds.Static {
		if err := check(e.Listener); err != nil {
			return "", false, err
		}
	}
	if selected == "" {
		return "", false, errors.New("no active serving gateway listener")
	}
	return selected, noFleetHeader, nil
}

type gatewayRouteMatch struct {
	Prefix  string
	Path    string
	Headers []envoyHeaderMatch
}

type dumpCluster struct {
	Name      string
	PerFilter map[string]json.RawMessage `json:"typed_per_filter_config"`
}

type dumpRoute struct {
	Name   string
	Match  json.RawMessage
	Action struct {
		Cluster string
		Weights *struct{ Clusters []dumpCluster } `json:"weighted_clusters"`
	} `json:"route"`
	PerFilter map[string]json.RawMessage `json:"typed_per_filter_config"`
}

type dumpVirtualHost struct {
	Domains   []string
	Routes    []dumpRoute
	PerFilter map[string]json.RawMessage `json:"typed_per_filter_config"`
	Matcher   json.RawMessage
}

func headerModel(h envoyHeaderMatch) string {
	if !strings.EqualFold(h.Name, "x-higress-llm-model") || h.Invert || h.String.IgnoreCase {
		return ""
	}
	if h.Exact != "" {
		return h.Exact
	}
	return h.String.Exact
}

func (r dumpRoute) directModel(plugin string) string {
	var shape map[string]json.RawMessage
	var m gatewayRouteMatch
	if r.Name == "" || r.PerFilter[plugin] != nil || json.Unmarshal(r.Match, &m) != nil || json.Unmarshal(r.Match, &shape) != nil || len(m.Headers) != 1 {
		return ""
	}
	for name := range shape {
		if name != "headers" && name != "prefix" && name != "case_sensitive" {
			return ""
		}
	}
	if m.Prefix != "/" && m.Prefix != "/v1" && m.Prefix != "/v1/" {
		return ""
	}
	if r.Action.Cluster == "" && (r.Action.Weights == nil || len(r.Action.Weights.Clusters) == 0) {
		return ""
	}
	if r.Action.Weights != nil && slices.ContainsFunc(r.Action.Weights.Clusters, func(t dumpCluster) bool { return t.Name == "" || t.PerFilter[plugin] != nil }) {
		return ""
	}
	return headerModel(m.Headers[0])
}

// An empty model covers any model. Unsupported match expressions conservatively overlap.
func (r dumpRoute) earlierModel(noFleetHeader bool) (string, bool) {
	var m gatewayRouteMatch
	if json.Unmarshal(r.Match, &m) != nil {
		return "", true
	}
	prefix := strings.ToLower(m.Prefix)
	if prefix != "" && !strings.HasPrefix("/v1/", prefix) && !strings.HasPrefix(prefix, "/v1/") {
		return "", false
	}
	if m.Path != "" && !strings.HasPrefix(strings.ToLower(m.Path), "/v1/") {
		return "", false
	}
	for _, h := range m.Headers {
		if noFleetHeader && strings.EqualFold(h.Name, "x-higress-llm-fleet") && !h.Invert && !h.TreatMissingAsEmpty && (h.Exact != "" || h.String.Exact != "") {
			return "", false
		}
		if model := headerModel(h); model != "" {
			return model, true
		}
	}
	return "", true
}

func gatewayVHost(hosts []dumpVirtualHost, authority string) int {
	best, class, length := -1, -1, -1
	for i, h := range hosts {
		for _, s := range h.Domains {
			d := strings.ToLower(s)
			kind := -1
			switch {
			case d == "*":
				kind = 0
			case !strings.Contains(d, "*") && d == authority:
				kind = 3
			case strings.Count(d, "*") == 1 && strings.HasPrefix(d, "*") && len(authority) > len(d)-1 && strings.HasSuffix(authority, d[1:]):
				kind = 2
			case strings.Count(d, "*") == 1 && strings.HasSuffix(d, "*") && len(authority) > len(d)-1 && strings.HasPrefix(authority, d[:len(d)-1]):
				kind = 1
			}
			if kind < 0 {
				continue
			}
			if kind > class || (kind == class && len(d) > length) {
				best, class, length = i, kind, len(d)
			} else if kind == class && len(d) == length && i != best {
				return -1
			}
		}
	}
	return best
}

func (c *gatewayReplicaConfig) readGatewayRoutes(raw json.RawMessage, selected, plugin string, origin *url.URL, noFleetHeader bool) error {
	var rds struct {
		Dynamic []struct {
			envoyDumpState
			Config struct {
				Name       string
				Type       string            `json:"@type"`
				Hosts      []dumpVirtualHost `json:"virtual_hosts"`
				IgnorePort bool              `json:"ignore_port_in_host_matching"`
			} `json:"route_config"`
		} `json:"dynamic_route_configs"`
	}
	if json.Unmarshal(raw, &rds) != nil {
		return errors.New("invalid Envoy RDS section")
	}
	found := false
	for _, e := range rds.Dynamic {
		if e.Config.Name != selected {
			continue
		}
		if found || !e.accepted() || e.Config.Type != envoyType+"envoy.config.route.v3.RouteConfiguration" {
			return errors.New("invalid selected route configuration")
		}
		found = true
		h := strings.ToLower(origin.Host)
		i := gatewayVHost(e.Config.Hosts, h)
		if bare := strings.ToLower(origin.Hostname()); origin.Port() != "" {
			j := gatewayVHost(e.Config.Hosts, bare)
			switch {
			case e.Config.IgnorePort:
				i = j
			case i != j:
				return errors.New("ambiguous port-sensitive gateway virtual host")
			}
		}
		if i < 0 {
			return errors.New("no serving virtual host for gateway authority")
		}
		host := e.Config.Hosts[i]
		if host.Matcher != nil || host.PerFilter[plugin] != nil {
			return errors.New("unsupported virtual host key-auth override or matcher")
		}
		// Envoy chooses the first matching route. Never prove a shadowed route.
		if len(host.PerFilter) != 0 {
			noFleetHeader = false
		}
		for _, r := range host.Routes {
			if len(r.PerFilter) != 0 || (r.Action.Weights != nil && slices.ContainsFunc(r.Action.Weights.Clusters, func(k dumpCluster) bool { return len(k.PerFilter) != 0 })) {
				noFleetHeader = false
				break
			}
		}
		blocked := map[string]bool{}
		for _, r := range host.Routes {
			if model := r.directModel(plugin); model != "" && !blocked[model] {
				if c.routes[r.Name] == nil {
					c.routes[r.Name] = map[string]bool{}
				}
				c.routes[r.Name][model] = true
			}
			if model, overlaps := r.earlierModel(noFleetHeader); overlaps {
				if model == "" {
					break
				}
				blocked[model] = true
			}
		}
	}
	if !found {
		return errors.New("serving RDS route configuration is unavailable")
	}
	return nil
}

func (c *gatewayReplicaConfig) readKeyAuth(value string) error {
	var cfg struct {
		Disabled  bool `json:"_disable_"`
		Consumers *[]struct {
			Name              string
			Credentials, Keys []string
			InHeader          bool `json:"in_header"`
		}
		Rules []json.RawMessage `json:"_rules_"`
	}
	if json.Unmarshal([]byte(value), &cfg) != nil || cfg.Consumers == nil || cfg.Disabled {
		return errors.New("invalid active key-auth configuration")
	}
	credentials := map[[32]byte]bool{}
	for _, entry := range *cfg.Consumers {
		if entry.Name == "" {
			return errors.New("unnamed key-auth consumer")
		}
		if _, dup := c.consumers[entry.Name]; dup {
			return errors.New("duplicate key-auth consumer")
		}
		for _, v := range entry.Credentials {
			h := sha256.Sum256([]byte(v))
			if credentials[h] {
				return errors.New("ambiguous key-auth credential")
			}
			credentials[h] = true
		}
		var hash [32]byte
		if len(entry.Credentials) == 1 && entry.InHeader && slices.ContainsFunc(entry.Keys, func(s string) bool { return strings.EqualFold(s, "Authorization") }) {
			hash = sha256.Sum256([]byte(entry.Credentials[0]))
		}
		c.consumers[entry.Name] = hash
	}
	// Plugin rules are ordered. An unsupported match may shadow every later direct route.
	for _, raw := range cfg.Rules {
		var fields map[string]json.RawMessage
		var rule struct {
			Routes   []string `json:"_match_route_"`
			Allow    []string
			Disabled bool `json:"_disable_"`
		}
		if json.Unmarshal(raw, &fields) != nil || json.Unmarshal(raw, &rule) != nil {
			return errors.New("invalid key-auth rule")
		}
		if len(rule.Routes) == 0 {
			break
		}
		simple := true
		for k := range fields {
			if k != "_match_route_" && k != "allow" && k != "_disable_" {
				simple = false
			}
		}
		for _, route := range rule.Routes {
			if _, earlier := c.allows[route]; earlier {
				continue
			}
			if simple && !rule.Disabled {
				c.allows[route] = rule.Allow
			} else {
				c.allows[route] = nil
			}
		}
	}
	return nil
}

// Higress scopes RDS by the local listener port and request host.
func scopedRouteName(hcm, raw json.RawMessage, port uint32, origin *url.URL) (string, error) {
	var decl struct {
		Name    string
		Builder struct {
			Fragments []map[string]map[string]json.RawMessage
		} `json:"scope_key_builder"`
		Dynamic *struct {
			Source struct{ ADS *struct{} } `json:"scoped_rds_config_source"`
		} `json:"scoped_rds"`
		Inline json.RawMessage `json:"scoped_route_configurations_list"`
	}
	if json.Unmarshal(hcm, &decl) != nil || decl.Name == "" || decl.Dynamic == nil || decl.Dynamic.Source.ADS == nil || decl.Inline != nil || len(decl.Builder.Fragments) != 2 {
		return "", errors.New("unsupported gateway scoped route discovery")
	}
	for i, typ := range []string{"local_port_value_extractor", "host_value_extractor"} {
		m := decl.Builder.Fragments[i]
		if v, ok := m[typ]; !ok || len(m) != 1 || v == nil || len(v) != 0 {
			return "", errors.New("unsupported gateway scoped route key")
		}
	}
	var srds struct {
		Dynamic []struct {
			envoyDumpState
			Name   string
			Routes []struct {
				Type   string          `json:"@type"`
				Route  string          `json:"route_configuration_name"`
				Inline json.RawMessage `json:"route_configuration"`
				Key    struct{ Fragments []map[string]string }
			} `json:"scoped_route_configs"`
		} `json:"dynamic_scoped_route_configs"`
	}
	if json.Unmarshal(raw, &srds) != nil {
		return "", errors.New("missing gateway SRDS configuration")
	}
	found := false
	var hosts []dumpVirtualHost
	var names []string
	for _, set := range srds.Dynamic {
		if set.Name != decl.Name {
			continue
		}
		if found || !set.accepted() {
			return "", errors.New("ambiguous or rejected gateway SRDS configuration")
		}
		found = true
		for _, scope := range set.Routes {
			fr := scope.Key.Fragments
			if len(fr) != 2 || len(fr[0]) != 1 || fr[0]["string_key"] == "" {
				return "", errors.New("invalid gateway scoped route port")
			}
			if fr[0]["string_key"] != strconv.FormatUint(uint64(port), 10) {
				continue
			}
			if scope.Type != envoyType+"envoy.config.route.v3.ScopedRouteConfiguration" || scope.Route == "" || scope.Inline != nil || len(fr[1]) != 1 || fr[1]["string_key"] == "" {
				return "", errors.New("invalid gateway scoped route entry")
			}
			hosts = append(hosts, dumpVirtualHost{Domains: []string{fr[1]["string_key"]}})
			names = append(names, scope.Route)
		}
	}
	// Require the same upstream RDS for every matching scope, including both forms
	// of the authority when the gateway URL has an explicit port.
	selectFor := func(authority string) (string, error) {
		selected := ""
		for i, h := range hosts {
			domain := strings.ToLower(h.Domains[0])
			if strings.Contains(domain, "*") && domain != "*" && !(strings.Count(domain, "*") == 1 && (strings.HasPrefix(domain, "*.") || strings.HasSuffix(domain, ".*"))) {
				return "", errors.New("unsupported scoped route hostname")
			}
			if gatewayVHost([]dumpVirtualHost{h}, authority) < 0 {
				continue
			}
			if selected != "" && selected != names[i] {
				return "", errors.New("overlapping gateway scoped routes")
			}
			selected = names[i]
		}
		if !found || selected == "" {
			return "", errors.New("gateway scoped route does not cover authority")
		}
		return selected, nil
	}
	selected, err := selectFor(strings.ToLower(origin.Host))
	if err != nil {
		return "", err
	}
	if origin.Port() != "" {
		bare, e := selectFor(strings.ToLower(origin.Hostname()))
		if e != nil || bare != selected {
			return "", errors.New("ambiguous port-sensitive gateway scoped route")
		}
	}
	return selected, nil
}

// Managed inference omits the fleet header. Bound-only routes cannot shadow a direct
// route when the active filter chain strips that header and has no writer for it.
func fleetHeaderAbsent(filters []envoyHTTPFilter, auth string, safeModelRouter bool, ecds json.RawMessage) bool {
	if len(filters) == 0 || filters[0].Name != "modelsphere.strip-caller-headers" || filters[0].Disabled {
		return false
	}
	var stripper struct {
		Type      string `json:"@type"`
		Mutations struct {
			Request []map[string]string `json:"request_mutations"`
		}
	}
	if json.Unmarshal(filters[0].Typed, &stripper) != nil || stripper.Type != envoyType+"envoy.extensions.filters.http.header_mutation.v3.HeaderMutation" {
		return false
	}
	removed := false
	for _, m := range stripper.Mutations.Request {
		if len(m) != 1 || m["remove"] == "" {
			return false
		}
		removed = removed || strings.EqualFold(m["remove"], "x-higress-llm-fleet")
	}
	if !removed {
		return false
	}
	prefix := strings.TrimSuffix(auth, "key-auth")
	authSeen, modelSeen := false, false
	for _, f := range filters[1:] {
		switch f.Name {
		case auth:
			authSeen = true
		case prefix + "model-router":
			if authSeen || modelSeen || f.Disabled || !safeModelRouter || f.Discovery == nil || !slices.Contains(f.Discovery.Types, envoyType+"envoy.extensions.filters.http.wasm.v3.Wasm") {
				return false
			}
			modelSeen = true
		case prefix + "ai-statistics", prefix + "ai-proxy", prefix + "ai-stream-guard", prefix + "ai-backend-router":
			if !authSeen || f.Discovery == nil {
				return false
			}
			config, err := wasmConfiguration(ecds, strings.TrimPrefix(f.Name, wasmResourcePrefix), false)
			if err != nil || strings.Contains(strings.ToLower(config), "x-higress-llm-fleet") {
				return false
			}
		default:
			native := map[string]string{"cors": "cors.v3.Cors", "compressor": "compressor.v3.Compressor", "custom_response": "custom_response.v3.CustomResponse", "rbac": "rbac.v3.RBAC", "local_ratelimit": "local_ratelimit.v3.LocalRateLimit", "fault": "fault.v3.HTTPFault", "router": "router.v3.Router"}
			kind, ok := strings.CutPrefix(f.Name, "envoy.filters.http.")
			suffix := native[kind]
			var t struct {
				Type string `json:"@type"`
			}
			if !ok || suffix == "" || f.Discovery != nil || json.Unmarshal(f.Typed, &t) != nil || t.Type != envoyType+"envoy.extensions.filters.http."+suffix || strings.Contains(strings.ToLower(string(f.Typed)), "x-higress-llm-fleet") {
				return false
			}
		}
	}
	return authSeen && modelSeen
}
