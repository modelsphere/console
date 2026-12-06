package server

import (
	"context"
	"fmt"
	"net/http"
	"net/url"
	"slices"

	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/gateway"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
)

// keysResource is the RBAC resource guarding the router's API keys: list,
// create, delete. Only system:masters has it unless a role grants it.
const keysResource = "apikeys"

// mountRouter serves /v1 (API keys + authorized Console sessions for Playground)
// and key management under /oapis/router.modelsphere.dev/v1alpha1/apikeys.
func (s *Server) mountRouter(mux *http.ServeMux) {
	mux.Handle("/v1/", s.router)
	mux.HandleFunc("GET "+routerAPIPrefix+"/apikeys", func(w http.ResponseWriter, r *http.Request) {
		if s.authorize(w, r, "list", keysResource, "") {
			s.router.ListKeys(w, r)
		}
	})
	mux.HandleFunc("POST "+routerAPIPrefix+"/apikeys", func(w http.ResponseWriter, r *http.Request) {
		if s.authorize(w, r, "create", keysResource, "") {
			s.router.CreateKey(w, r, identityFrom(r.Context()).Name)
		}
	})
	mux.HandleFunc("DELETE "+routerAPIPrefix+"/apikeys/{id}", func(w http.ResponseWriter, r *http.Request) {
		if s.authorize(w, r, "delete", keysResource, r.PathValue("id")) {
			s.router.DeleteKey(w, r, r.PathValue("id"), identityFrom(r.Context()).Name)
		}
	})
}

const (
	routerAPIPrefix = "/oapis/router.modelsphere.dev/v1alpha1"
)

// mountRouterMetadata exposes the non-OpenAI gateway inspection endpoints
// (/oapis/router.modelsphere.dev/v1alpha1/{routes,route-options}) used by
// Playground and Inferences UI so all inference traffic can go through /v1/*.
func (s *Server) mountRouterMetadata(mux *http.ServeMux) {
	routesPath := routerAPIPrefix + "/routes"
	routeOptionsPath := routerAPIPrefix + "/route-options"

	backendName := s.cfg.Router.Backend
	if backendName == "" {
		backendName = "llm"
	}
	var backend config.Backend
	found := false
	for _, b := range s.cfg.ConfiguredBackends() {
		if b.Name == backendName {
			backend = b
			found = true
			break
		}
	}
	resolve := s.backendTargets()[backendName]
	if !found || resolve == nil {
		mux.HandleFunc(routesPath, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet && r.Method != http.MethodHead {
				w.Header().Set("Allow", "GET, HEAD")
				writeError(w, http.StatusMethodNotAllowed, "GET required")
				return
			}
			writeError(w, http.StatusNotFound, "no gateway backend configured")
		})
		mux.HandleFunc(routeOptionsPath, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet {
				w.Header().Set("Allow", "GET")
				writeError(w, http.StatusMethodNotAllowed, "GET required")
				return
			}
			writeError(w, http.StatusNotFound, "no gateway backend configured")
		})
		return
	}

	catalogResolve := resolve
	if backend.Gateway != nil {
		catalogResolve = gatewayResolver(gateway.NewResolver(backend, s.kube, s.log).ResolveCatalog)
	}
	mux.HandleFunc(routeOptionsPath, func(w http.ResponseWriter, r *http.Request) {
		s.handleRouteOptions(w, r, backend, catalogResolve)
	})
	mux.HandleFunc(routesPath, func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			w.Header().Set("Allow", "GET, HEAD")
			writeError(w, http.StatusMethodNotAllowed, "GET required")
			return
		}
		verb, name := backendAccess(backend, r.Method, "/routes")
		if !s.authorize(w, r, verb, backendResource, name) {
			return
		}
		target, err := resolve(r.Context())
		if err != nil {
			writeError(w, http.StatusBadGateway, fmt.Sprintf("backend %s: %v", backend.Name, err))
			return
		}
		c, err := s.models.get(r.Context(), backend.Name, target, "")
		if err != nil {
			writeError(w, http.StatusBadGateway, fmt.Sprintf("backend %s: %v", backend.Name, err))
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"routes": c.routes})
	})
}

// v1SessionAuth authenticates logged-in Console users on /v1 when they do not
// present an API key. An explicit non-session Authorization header (such as a
// bogus API key) never falls back to a browser session cookie.
func (s *Server) v1SessionAuth(r *http.Request) (router.Key, int, string, string) {
	if s.cfg.Server.Auth.Disabled && r.Header.Get("Authorization") != "" {
		return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "Invalid API key"
	}
	id := identityFrom(r.Context())
	if id == nil {
		return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "Invalid API key"
	}
	if !s.cfg.Server.Auth.Disabled {
		if s.store == nil {
			return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "Invalid API key"
		}
		u, err := s.store.GetUser(r.Context(), id.Name)
		if err != nil {
			return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "Invalid API key"
		}
		if u.RequiresPasswordReset() {
			return router.Key{}, http.StatusForbidden, "password_reset_required", "请先修改初始密码"
		}
	}
	backendName := s.cfg.Router.Backend
	if backendName == "" {
		backendName = "llm"
	}
	ok, err := s.authz.Authorize(r.Context(), id, iam.Attributes{
		Verb:     backendVerb(r.Method),
		APIGroup: iam.Group,
		Resource: backendResource,
		Name:     backendName,
	})
	if err != nil {
		return router.Key{}, http.StatusInternalServerError, "server_error", "authorization check failed"
	}
	if !ok {
		return router.Key{}, http.StatusForbidden, "forbidden", fmt.Sprintf("forbidden: %s %s/%s", backendVerb(r.Method), backendResource, backendName)
	}
	return router.Key{ID: "session", Name: "session"}, 0, "", ""
}

// routerBackend is the router's view of a backend: its models, and the route for
// one of them, through the same index the Playground uses.
type routerBackend struct {
	s       *Server
	name    string
	resolve targetResolver
}

func (rb routerBackend) Models(ctx context.Context) ([]string, error) {
	t, err := rb.resolve(ctx)
	if err != nil {
		return nil, err
	}
	c, err := rb.s.models.get(ctx, rb.name, t, "")
	if err != nil {
		return nil, err
	}
	return c.models, nil
}

func (rb routerBackend) Target(ctx context.Context, model string) (*router.Target, error) {
	t, err := rb.resolve(ctx)
	if err != nil {
		return nil, err
	}
	c, err := rb.s.models.get(ctx, rb.name, t, model)
	if err != nil {
		return nil, err
	}
	route, err := c.routeFor(model, t)
	if err != nil {
		return nil, err
	}
	u, err := url.Parse(routeURL(t, route))
	if err != nil {
		return nil, err
	}
	return &router.Target{URL: *u, Header: t.header, Key: t.key}, nil
}

func (rb routerBackend) TargetRoute(ctx context.Context, route string) (*router.Target, error) {
	t, err := rb.resolve(ctx)
	if err != nil {
		return nil, err
	}
	if len(t.routes) > 0 && !slices.Contains(t.routes, route) {
		return nil, router.ErrUnknownRoute
	}
	targetURL := t.url.String()
	if len(t.routes) > 0 {
		targetURL = routeURL(t, route)
	}
	u, err := url.Parse(targetURL)
	if err != nil {
		return nil, err
	}
	return &router.Target{URL: *u, Header: t.header, Key: t.key}, nil
}
