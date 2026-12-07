package server

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strings"

	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/gateway"
)

// backendResource is the RBAC resource a backend is authorized as; the backend's
// name is the resourceName. A role granting verbs ["get"] on resources
// ["backends"], resourceNames ["swiss"] gives read-only access to swiss.
const backendResource = "backends"

// backendTarget is where one inference gateway request goes and what credential
// it carries. Control-plane backends are served through ReverseProxy CRs; this
// target resolution serves /v1/* and /oapis/router.modelsphere.dev/v1alpha1/*.
type backendTarget struct {
	url    url.URL
	header string
	key    string
	// routes, on a gateway: the request goes to url plus the one serving its
	// model (see modelIndex).
	routes []string
}

func backendAccess(b config.Backend, method, relative string) (verb, resourceName string) {
	verb, resourceName = backendVerb(method), b.Name
	longest := 0
	for _, rule := range b.AccessRules {
		prefix := rule.PathPrefix
		if len(prefix) > longest && (prefix == "/" || relative == prefix || strings.HasPrefix(relative, prefix+"/")) &&
			slices.Contains(rule.Methods, method) {
			verb, resourceName = rule.Verb, rule.ResourceName
			longest = len(prefix)
		}
	}
	return verb, resourceName
}

// backendTargets resolves each configured inference gateway target once for the
// process so /v1/* and /oapis/router.modelsphere.dev/v1alpha1/* share the same
// gateway resolver cache.
func (s *Server) backendTargets() map[string]targetResolver {
	s.targetsOnce.Do(func() {
		s.targets = map[string]targetResolver{}
		for _, b := range s.cfg.ConfiguredBackends() {
			resolve, err := s.targetFunc(b)
			if err != nil {
				s.log.Error("backend skipped", "backend", b.Name, "err", err)
				continue
			}
			s.targets[b.Name] = resolve
		}
	})
	return s.targets
}

type targetResolver func(context.Context) (*backendTarget, error)

// targetFunc resolves an inference gateway target from the cluster (gateway
// config) or from an explicit URL (local development / tests).
func (s *Server) targetFunc(b config.Backend) (targetResolver, error) {
	if b.Gateway != nil {
		if s.kube == nil {
			return nil, fmt.Errorf("gateway %+v needs cluster access, and this console has none", *b.Gateway)
		}
		return gatewayResolver(gateway.NewResolver(b, s.kube, s.log).Resolve), nil
	}

	target, err := url.Parse(b.URL)
	if err != nil {
		return nil, fmt.Errorf("bad url %q: %w", b.URL, err)
	}
	key := b.APIKey()
	if b.APIKeyEnv != "" && key == "" {
		s.log.Warn("backend credential is empty: requests go without it", "backend", b.Name, "env", b.APIKeyEnv)
	}
	fixed := &backendTarget{url: *target, header: "Authorization"}
	if key != "" {
		fixed.key = "Bearer " + key
	}
	return func(context.Context) (*backendTarget, error) { return fixed, nil }, nil
}

func gatewayResolver(resolve func(context.Context) (*gateway.Entry, error)) targetResolver {
	return func(ctx context.Context) (*backendTarget, error) {
		entry, err := resolve(ctx)
		if err != nil {
			return nil, err
		}
		base, err := url.Parse(entry.Base)
		if err != nil {
			return nil, err
		}
		return &backendTarget{url: *base, header: entry.Header, key: entry.Key, routes: entry.Routes}, nil
	}
}

// backendVerb maps an HTTP method onto the RBAC verb checked for it.
func backendVerb(method string) string {
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		return "get"
	case http.MethodPost:
		return "create"
	case http.MethodPut, http.MethodPatch:
		return "update"
	case http.MethodDelete:
		return "delete"
	}
	return strings.ToLower(method)
}
