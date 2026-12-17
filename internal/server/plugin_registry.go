package server

import (
	"bytes"
	"net/http"
	"slices"
	"time"

	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/pluginregistry"
)

func (s *Server) serveRegisteredPluginAsset(w http.ResponseWriter, r *http.Request, id, asset string) bool {
	if s.plugins == nil {
		return false
	}
	for _, entry := range s.plugins.Entries() {
		if entry.Plugin.Name != id {
			continue
		}
		data, ok := entry.Files[asset]
		if !ok || !config.ValidPluginAsset(asset) {
			http.NotFound(w, r)
			return true
		}
		w.Header().Set("Cache-Control", "no-store")
		http.ServeContent(w, r, asset, time.Time{}, bytes.NewReader(data))
		return true
	}
	return false
}

func (s *Server) serveContentAddressedPluginAsset(w http.ResponseWriter, r *http.Request, group, apiVersion, name, hash, asset string) bool {
	if s.plugins == nil {
		return false
	}
	for _, entry := range s.plugins.Entries() {
		meta := entry.Plugin.Status.PluginMeta
		if meta == nil || meta.Group != group || meta.APIVersion != apiVersion || meta.Name != name || entry.ContentHash != hash {
			continue
		}
		data, ok := entry.Files[asset]
		if !ok || !config.ValidPluginAsset(asset) {
			http.NotFound(w, r)
			return true
		}
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		http.ServeContent(w, r, asset, time.Time{}, bytes.NewReader(data))
		return true
	}
	return false
}

// skipAuthReverseProxies runs before host authentication for ReverseProxy CRs
// explicitly marked skipAuthentication: true (matching Global's skip-auth filter).
func (s *Server) skipAuthReverseProxies(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.plugins != nil && !s.nativeInferencePath(r.URL.Path) {
			request := localPluginRequest(r)
			if s.nativeInferencePath(request.URL.Path) {
				next.ServeHTTP(w, r)
				return
			}
			if route, name, ok := s.matchReverseProxyRoute(request, true); ok {
				if !isCanonicalSkipAuthPath(request) {
					writeError(w, http.StatusBadRequest, "invalid request path")
					return
				}
				if s.sharedInferenceProxy(request.URL.Path, name, route) && !s.allowSharedInferenceProxy(w, request, true) {
					return
				}
				s.servePluginRoute(w, request, name, route)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) pluginBackends(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if s.plugins != nil && !s.nativeInferencePath(r.URL.Path) {
			request := localPluginRequest(r)
			deprecated := false
			if mapped, ok := legacySwissRequest(request); ok {
				request = mapped
				deprecated = true
			}
			if s.nativeInferencePath(request.URL.Path) {
				next.ServeHTTP(w, r)
				return
			}
			if route, name, ok := s.matchReverseProxyRoute(request, false); ok {
				if s.sharedInferenceProxy(request.URL.Path, name, route) && !s.allowSharedInferenceProxy(w, request, false) {
					return
				}
				if !s.allowPluginRequest(w, request, name) {
					return
				}
				if deprecated {
					w.Header().Set("Deprecation", "true")
				}
				s.servePluginRoute(w, request, name, route)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

const (
	reverseProxyBackendLabel         = "modelsphere.dev/backend"
	reverseProxyWritePermissionLabel = "modelsphere.dev/write-permission"
)

func standaloneBackendName(route pluginregistry.Route) string {
	if name := route.Labels[reverseProxyBackendLabel]; name != "" {
		return name
	}
	return route.Name
}

func (s *Server) matchReverseProxyRoute(request *http.Request, skipAuth bool) (pluginregistry.Route, string, bool) {
	for _, entry := range s.plugins.Entries() {
		for _, route := range entry.Routes {
			if route.Spec.Directives.SkipAuthentication != skipAuth {
				continue
			}
			if !matchReverseProxy(route.Spec.Matcher, request) {
				continue
			}
			name := entry.Plugin.Name
			if entry.Plugin.Status.PluginMeta != nil && entry.Plugin.Status.PluginMeta.Name != "" {
				name = entry.Plugin.Status.PluginMeta.Name
			}
			return route, name, true
		}
	}
	for _, route := range s.plugins.StandaloneRoutes() {
		if route.Spec.Directives.SkipAuthentication != skipAuth {
			continue
		}
		if !matchReverseProxy(route.Spec.Matcher, request) {
			continue
		}
		return route, standaloneBackendName(route), true
	}
	return pluginregistry.Route{}, "", false
}

func (s *Server) registeredBackends() []config.Backend {
	backends := s.cfg.ConfiguredBackends()
	if s.plugins == nil {
		return backends
	}
	seen := make(map[string]struct{}, len(backends))
	for _, backend := range backends {
		seen[backend.Name] = struct{}{}
	}
	for _, entry := range s.plugins.Entries() {
		if !slices.ContainsFunc(entry.Routes, func(route pluginregistry.Route) bool { return !route.Spec.Directives.SkipAuthentication }) {
			continue
		}
		name := entry.Plugin.Name
		if entry.Plugin.Status.PluginMeta != nil && entry.Plugin.Status.PluginMeta.Name != "" {
			name = entry.Plugin.Status.PluginMeta.Name
		}
		if _, ok := seen[name]; !ok {
			seen[name] = struct{}{}
			backends = append(backends, config.Backend{Name: name, URL: "registered", WritePermission: name + ".write"})
		}
	}
	for _, route := range s.plugins.StandaloneRoutes() {
		if route.Spec.Directives.SkipAuthentication {
			continue
		}
		name := standaloneBackendName(route)
		if _, ok := seen[name]; !ok {
			seen[name] = struct{}{}
			backends = append(backends, config.Backend{
				Name:            name,
				URL:             "registered",
				WritePermission: route.Labels[reverseProxyWritePermissionLabel],
			})
		}
	}
	return backends
}
