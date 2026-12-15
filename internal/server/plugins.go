package server

import (
	"fmt"
	"net/http"
	"sort"
	"strings"

	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/pluginregistry"
)

// pluginManifest is the descriptor the SPA reads from /plugins/index.json.
// Navigation and pages come from the plugin's own SDK registration; the
// descriptor points at the content-addressed files and API prefixes the release provides.
type pluginManifest struct {
	ID         string                  `json:"id"`
	Group      string                  `json:"group,omitempty"`
	Version    string                  `json:"version,omitempty"`
	Entry      string                  `json:"entry"`
	Candidates string                  `json:"candidates,omitempty"`
	Styles     []string                `json:"styles,omitempty"`
	Backend    *pluginBackendManifest  `json:"backend,omitempty"`
	Backends   []pluginBackendManifest `json:"backends,omitempty"`
}

type pluginBackendManifest struct {
	Name            string `json:"name"`
	Prefix          string `json:"prefix"`
	WritePermission string `json:"writePermission,omitempty"`
}

func (s *Server) handlePluginIndex(writer http.ResponseWriter, _ *http.Request) {
	writer.Header().Set("Cache-Control", "no-store")
	writeJSON(writer, http.StatusOK, s.pluginIndex())
}

// pluginIndex lists the installed releases the registry currently serves.
// Everything comes from Plugin and ReverseProxy CR snapshots; Console holds no
// plugin registration of its own.
func (s *Server) pluginIndex() []pluginManifest {
	plugins := []pluginManifest{}
	if s.plugins == nil {
		return plugins
	}
	for _, entry := range s.plugins.Entries() {
		meta := entry.Plugin.Status.PluginMeta
		fs := entry.Plugin.Status.FrontendStatus
		if meta == nil || fs == nil || !fs.Distributed || fs.EntryURL == "" {
			continue
		}
		baseURL := pluginAssetBaseURL(entry)
		manifest := pluginManifest{
			ID:      meta.Name,
			Group:   meta.Group,
			Version: meta.Version,
			Entry:   fs.EntryURL,
		}
		if _, ok := entry.Files["candidates.json"]; ok {
			manifest.Candidates = baseURL + "/candidates.json"
		}
		for asset := range entry.Files {
			if strings.HasSuffix(asset, ".css") {
				manifest.Styles = append(manifest.Styles, baseURL+"/"+asset)
			}
		}
		sort.Strings(manifest.Styles)
		for _, route := range entry.Routes {
			if route.Spec.Directives.SkipAuthentication {
				continue
			}
			bm := pluginBackendManifest{
				Name:            meta.Name,
				Prefix:          strings.TrimSuffix(route.Spec.Matcher.Path, "/*"),
				WritePermission: meta.Name + ".write",
			}
			manifest.Backends = append(manifest.Backends, bm)
			if manifest.Backend == nil {
				first := bm
				manifest.Backend = &first
			}
		}
		plugins = append(plugins, manifest)
	}
	return plugins
}

func pluginAssetBaseURL(entry *pluginregistry.Entry) string {
	meta := entry.Plugin.Status.PluginMeta
	if entry.ContentHash != "" && meta != nil && meta.Group != "" && meta.APIVersion != "" && meta.Name != "" {
		return fmt.Sprintf("/plugins/%s/%s/%s/%s", meta.Group, meta.APIVersion, meta.Name, entry.ContentHash)
	}
	return "/plugins/" + entry.Plugin.Name
}

func (s *Server) handlePluginAsset(writer http.ResponseWriter, request *http.Request) {
	id, asset := request.PathValue("id"), request.PathValue("asset")
	if !s.serveRegisteredPluginAsset(writer, request, id, asset) {
		http.NotFound(writer, request)
	}
}

func (s *Server) handleContentAddressedPluginAsset(writer http.ResponseWriter, request *http.Request) {
	group := request.PathValue("group")
	apiVersion := request.PathValue("apiVersion")
	name := request.PathValue("name")
	hash := request.PathValue("hash")
	asset := request.PathValue("asset")
	if !s.serveContentAddressedPluginAsset(writer, request, group, apiVersion, name, hash, asset) {
		http.NotFound(writer, request)
	}
}

func pluginPaths(next http.Handler) http.Handler {
	return http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		if strings.HasPrefix(request.URL.Path, "/plugins/") && !config.ValidPluginAsset(strings.TrimPrefix(request.URL.Path, "/plugins/")) {
			http.NotFound(writer, request)
			return
		}
		next.ServeHTTP(writer, request)
	})
}
