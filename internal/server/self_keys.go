package server

import (
	"context"
	"errors"
	"net/http"
	"slices"
	"time"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
)

const selfKeysResource = "selfapikeys"

func (s *Server) mountSelfKeys(mux *http.ServeMux) {
	path := routerAPIPrefix + "/me/apikeys"
	mux.HandleFunc("GET "+path+"/scope-options", s.withKeyOwner("list", func(w http.ResponseWriter, r *http.Request, owner router.KeyOwner) {
		s.router.ListScopeOptions(w, r, owner, s.keyResources())
	}))
	mux.HandleFunc("GET "+path, s.withKeyOwner("list", func(w http.ResponseWriter, r *http.Request, owner router.KeyOwner) {
		s.router.ListOwnKeys(w, r, owner, s.keyResources())
	}))
	mux.HandleFunc("GET "+path+"/{id}", s.withKeyOwner("list", func(w http.ResponseWriter, r *http.Request, owner router.KeyOwner) {
		s.router.GetOwnKey(w, r, owner, r.PathValue("id"), s.keyResources())
	}))
	mux.HandleFunc("POST "+path, s.withKeyOwner("create", func(w http.ResponseWriter, r *http.Request, owner router.KeyOwner) {
		s.router.CreateOwnKey(w, r, owner, identityFrom(r.Context()).Name, s.keyResources())
	}))
	mux.HandleFunc("PATCH "+path+"/{id}", s.withKeyOwner("patch", func(w http.ResponseWriter, r *http.Request, owner router.KeyOwner) {
		s.router.EditOwnKey(w, r, owner, r.PathValue("id"), s.keyResources())
	}))
	mux.HandleFunc("DELETE "+path+"/{id}", s.withKeyOwner("delete", func(w http.ResponseWriter, r *http.Request, owner router.KeyOwner) {
		s.router.DeleteOwnKey(w, r, owner, r.PathValue("id"), s.keyResources())
	}))
	mux.HandleFunc("GET "+routerAPIPrefix+"/me/model-access", s.withKeyOwner("list", s.handleOwnModelAccess))
}

func (s *Server) withKeyOwner(verb string, next func(http.ResponseWriter, *http.Request, router.KeyOwner)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		r = withFleetAccessReads(r)
		user, _ := r.Context().Value(activeUserKey).(*iam.User)
		id := selfKeyIdentity(identityFrom(r.Context()), user)
		if id == nil {
			writeError(w, http.StatusUnauthorized, "an active IAM session is required; sign in again")
			return
		}
		r = r.WithContext(withIdentity(r.Context(), id))
		if !s.authorize(w, r, verb, selfKeysResource, r.PathValue("id")) {
			return
		}
		active, err := s.managedKeysActive(r.Context())
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "API key migration state is unavailable")
			return
		}
		if !active {
			writeError(w, http.StatusNotFound, "owner-scoped API keys are not enabled for this site")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		next(w, r, router.KeyOwner{UID: id.UID, SiteID: s.cfg.Router.SelfAPIKeysSite})
	}
}

func selfKeyIdentity(id *iam.Identity, user *iam.User) *iam.Identity {
	if id == nil || user == nil || id.UID == "" || id.UID != string(user.UID) || user.DeletionTimestamp != nil ||
		(user.Status.State != "" && user.Status.State != iam.UserActive) {
		return nil
	}
	current := *id
	current.Groups = slices.Clone(user.Spec.Groups)
	if !slices.Contains(current.Groups, "system:authenticated") {
		current.Groups = append(current.Groups, "system:authenticated")
	}
	return &current
}

func (s *Server) keyResources() router.KeyResources {
	if s.fleetAccess == nil {
		return nil
	}
	return s.fleetAccess
}

func (s *Server) handleOwnModelAccess(w http.ResponseWriter, r *http.Request, owner router.KeyOwner) {
	if site := r.URL.Query().Get("site"); site != "" && site != owner.SiteID {
		writeError(w, http.StatusNotFound, "site not found")
		return
	}
	if s.fleetAccess == nil {
		writeError(w, http.StatusServiceUnavailable, "Fleet access is unavailable")
		return
	}
	uid := r.URL.Query().Get("fleetUID")
	if uid == "" {
		writeError(w, http.StatusBadRequest, "fleetUID is required")
		return
	}
	ctx := r.Context()
	options, err := s.fleetAccess.ScopeOptions(ctx, owner)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "Fleet access is unavailable")
		return
	}
	index := slices.IndexFunc(options, func(f router.KeyFleet) bool { return f.FleetUID == uid })
	if index < 0 {
		writeError(w, http.StatusNotFound, "Fleet is not available")
		return
	}
	list, err := s.keyStore.OwnedKeys(ctx, owner)
	if err != nil {
		writeError(w, http.StatusServiceUnavailable, "API keys are unavailable")
		return
	}
	type invocationKey struct {
		ID     string `json:"id"`
		Name   string `json:"name"`
		Masked string `json:"masked"`
	}
	keys := []invocationKey{}
	for _, key := range list {
		if key.State != router.KeyActive || key.Expired(time.Now()) {
			continue
		}
		models, _, err := s.fleetAccess.resolveKeyBindings(ctx, key, options[index].DefaultName)
		if errors.Is(err, router.ErrModelPending) || errors.Is(err, router.ErrModelForbidden) {
			continue
		}
		if err != nil {
			writeError(w, http.StatusServiceUnavailable, "Fleet bindings are unavailable")
			return
		}
		if slices.ContainsFunc(models, func(m router.ModelAccess) bool { return m.FleetUID == uid }) {
			keys = append(keys, invocationKey{key.ID, key.Name, key.Masked()})
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"fleetUID": uid, "defaultName": options[index].DefaultName,
		"baseURL": s.fleetAccess.site.PublicBaseURL, "apiKeysPath": "/router/api-keys", "keys": keys})
}

func (s *Server) runKeyCleanup(ctx context.Context) {
	if s.fleetAccess == nil || s.keyStore == nil || s.store == nil {
		return
	}
	ticker := time.NewTicker(15 * time.Second)
	defer ticker.Stop()
	for {
		err := s.keyStore.CleanManagedKeys(ctx, s.fleetAccess.site.Site, s.fleetAccess, func(ctx context.Context, key router.Key) (bool, error) {
			user, err := s.store.GetUser(ctx, key.CreatedBy)
			if apierrors.IsNotFound(err) {
				return false, nil
			}
			if err != nil {
				return false, err
			}
			if selfKeyIdentity(&iam.Identity{Name: key.CreatedBy, UID: key.OwnerUID}, user) == nil {
				return false, nil
			}
			return true, s.fleetAccess.reconcileKeyScope(ctx, key)
		})
		if err != nil && ctx.Err() == nil {
			s.log.Warn("API key reconciliation incomplete", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
