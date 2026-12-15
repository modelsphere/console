package server

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/pluginregistry"
	"github.com/modelsphere/console/internal/router"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

type managedFleetAccess struct {
	*fleetAccessService
	gateway url.URL
}

func (a managedFleetAccess) ValidateKeyOwner(ctx context.Context, key router.Key) error {
	if key.ConsumerUID == "" || key.OwnerUID == "" || key.SiteID != a.site.Site || key.CreatedBy == "" {
		return router.ErrInvalid
	}
	u, err := a.s.store.GetUser(ctx, key.CreatedBy)
	if apierrors.IsNotFound(err) {
		return router.ErrInvalid
	}
	if err != nil {
		return err
	}
	id := selfKeyIdentity(&iam.Identity{Name: key.CreatedBy, UID: key.OwnerUID}, u)
	if id == nil || u.RequiresPasswordReset() {
		return router.ErrInvalid
	}
	return nil
}

func (a managedFleetAccess) Models(ctx context.Context, key router.Key) ([]string, error) {
	models, _, err := a.resolveKeyBindings(ctx, key, "")
	names := make([]string, 0, len(models))
	for _, model := range models {
		names = append(names, model.Name)
	}
	return names, err
}

func (a managedFleetAccess) ResolveModel(ctx context.Context, key router.Key, model string) (*router.Target, error) {
	if model == "" {
		return nil, router.ErrModelForbidden
	}
	models, credentials, err := a.resolveKeyBindings(ctx, key, model)
	if err != nil {
		return nil, err
	}
	if len(models) != 1 || credentials == nil || len(credentials.Data) != 1 || !key.MatchesValue(string(credentials.Data["key"])) {
		return nil, errors.New("key consumer credential does not match the issued key")
	}
	return &router.Target{FleetUID: models[0].FleetUID, URL: a.gateway, Header: "Authorization", Key: "Bearer " + string(credentials.Data["key"])}, nil
}

func (s *Server) managedSessionAuth(r *http.Request) (router.Key, int, string, string) {
	id := s.v1SessionIdentity(r)
	if id == nil || id.UID == "" {
		return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "An active Console session is required"
	}
	user, err := s.store.GetUser(r.Context(), id.Name)
	if err != nil && !apierrors.IsNotFound(err) {
		return router.Key{}, http.StatusServiceUnavailable, "service_unavailable", "Console identity cannot be checked right now"
	}
	if selfKeyIdentity(id, user) == nil {
		return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "An active Console session is required"
	}
	if user.RequiresPasswordReset() {
		return router.Key{}, http.StatusForbidden, "password_reset_required", "请先修改初始密码"
	}
	selected := r.Header.Values("X-ModelSphere-Key-ID")
	if len(selected) != 1 || selected[0] == "" {
		return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "Select one of your API keys"
	}
	key, err := s.keyStore.GetActiveOwned(r.Context(), router.KeyOwner{UID: id.UID, SiteID: s.cfg.Router.SelfAPIKeysSite}, selected[0])
	switch {
	case errors.Is(err, router.ErrExpired):
		return router.Key{}, http.StatusUnauthorized, "expired_api_key", "The selected API key has expired"
	case errors.Is(err, router.ErrInvalid), errors.Is(err, router.ErrNotFound):
		return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "Invalid API key"
	case err != nil:
		return router.Key{}, http.StatusServiceUnavailable, "service_unavailable", "API keys cannot be checked right now"
	case key.ConsumerUID == "":
		return router.Key{}, http.StatusUnauthorized, "invalid_api_key", "Reissue this API key"
	}
	return key, 0, "", ""
}

func (s *Server) allowInferenceDiagnostics(w http.ResponseWriter, r *http.Request) bool {
	active, err := s.managedKeysActive(r.Context())
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "API key migration state is unavailable")
		return false
	}
	if !active {
		return true
	}
	user, _ := r.Context().Value(activeUserKey).(*iam.User)
	id := selfKeyIdentity(identityFrom(r.Context()), user)
	if id == nil || !id.IsSystemMaster() {
		writeError(w, http.StatusForbidden, "inference diagnostics require a global administrator")
		return false
	}
	return true
}

func (s *Server) allowSharedInferenceProxy(w http.ResponseWriter, r *http.Request, skipAuth bool) bool {
	if s.keyStore == nil {
		writeError(w, http.StatusServiceUnavailable, "API key migration state is unavailable")
		return false
	}
	state, err := s.keyStore.KeyMigration(r.Context())
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "API key migration state is unavailable")
		return false
	}
	switch state.Phase(time.Now()) {
	case router.MigrationPrepared:
		return true
	case router.MigrationOverlap:
		if !skipAuth && state.Site == s.cfg.Router.SelfAPIKeysSite {
			return s.allowInferenceDiagnostics(w, r)
		}
	}
	writeError(w, http.StatusForbidden, "shared inference proxy is disabled")
	return false
}

// Keep the native inference and router APIs ahead of all plugin matches.
func (s *Server) nativeInferencePath(path string) bool {
	return s.cfg.Router.SelfAPIKeysSite != "" && (underPrefix(path, "/v1") || underPrefix(path, routerAPIPrefix))
}

func underPrefix(path, prefix string) bool {
	return path == prefix || strings.HasPrefix(path, prefix+"/")
}

func (s *Server) sharedInferenceProxy(path, name string, route pluginregistry.Route) bool {
	if s.cfg.Router.SelfAPIKeysSite == "" {
		return false
	}
	backendName := s.cfg.Router.Backend
	if backendName == "" {
		backendName = config.DefaultRouterBackend
	}
	if name == backendName || underPrefix(path, "/api/llm") {
		return true
	}
	upstream, err := url.Parse(route.Spec.Upstream.RawURL())
	if err != nil || upstream.Hostname() == "" {
		return false
	}
	if fleet := s.cfg.Router.FleetAccess; fleet != nil {
		if gateway, err := fleet.InferenceGateway(); err == nil && sameInferenceHost(upstream.Hostname(), gateway.Hostname()) {
			return true
		}
	}
	for _, b := range s.cfg.ConfiguredBackends() {
		if b.Name != backendName && b.Gateway == nil {
			continue
		}
		if underPrefix(path, b.Prefix) {
			return true
		}
		if b.Gateway != nil {
			svc, namespace, ok := cluster.ParseClusterServiceHost(upstream.Hostname())
			if ok && namespace+"/"+svc == b.Gateway.Service {
				return true
			}
		}
		if target, err := url.Parse(b.URL); err == nil && sameInferenceHost(upstream.Hostname(), target.Hostname()) {
			return true
		}
	}
	return false
}

func sameInferenceHost(a, b string) bool {
	a, b = strings.TrimSuffix(a, "."), strings.TrimSuffix(b, ".")
	if strings.EqualFold(a, b) {
		return true
	}
	as, an, aService := cluster.ParseClusterServiceHost(a)
	bs, bn, bService := cluster.ParseClusterServiceHost(b)
	return aService && bService && as == bs && an == bn
}
