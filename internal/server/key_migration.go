package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"time"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/router"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation"
)

const keyMigrationPath = routerAPIPrefix + "/key-migration"

func (s *Server) CheckKeyMigration(ctx context.Context, keys *router.Store) error {
	if err := s.checkFleetPilot(ctx); err != nil {
		return err
	}
	state, err := keys.KeyMigration(ctx)
	if err != nil {
		return fmt.Errorf("check API key migration: %w", err)
	}
	if state.Site != "" && state.Site != s.cfg.Router.SelfAPIKeysSite {
		return fmt.Errorf("API key migration is already pinned to site %q; preserve router.selfAPIKeysSite", state.Site)
	}
	if state.Phase(time.Now()) == router.MigrationOverlap && s.backendTargets()[s.cfg.Router.Backend] == nil {
		return errors.New("the active Key overlap requires the existing legacy inference backend")
	}
	return nil
}

func (s *Server) checkFleetPilot(ctx context.Context) error {
	fleet := s.cfg.Router.FleetAccess
	if fleet == nil && s.cfg.Router.SelfAPIKeysSite == "" {
		return nil
	}
	if fleet == nil || len(validation.IsDNS1123Label(fleet.Namespace)) != 0 || s.kube.Typed() == nil {
		return errors.New("Fleet pilot requires exactly one Fleet namespace")
	}
	if site := s.cfg.Router.SelfAPIKeysSite; site != "" {
		if fleet.Site != site {
			return errors.New("Fleet pilot site must match router.selfAPIKeysSite")
		}
		if _, err := fleet.InferenceGateway(); err != nil {
			return err
		}
	}
	ns, err := s.kube.Typed().CoreV1().Namespaces().Get(ctx, fleet.Namespace, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("check Fleet namespace %q: %w", fleet.Namespace, err)
	}
	if ns.DeletionTimestamp != nil || (ns.Status.Phase != "" && ns.Status.Phase != corev1.NamespaceActive) {
		return fmt.Errorf("Fleet namespace %q is not active", fleet.Namespace)
	}
	if s.cfg.Router.SelfAPIKeysSite != "" {
		crd, err := s.kube.Dynamic().Resource(consumerCRDGVR).Get(ctx, "apiconsumers.routing.modelsphere.dev", metav1.GetOptions{})
		if err != nil {
			return fmt.Errorf("check APIConsumer CRD: %w", err)
		}
		if !supportsFleetBindings(crd) {
			return errors.New("install the APIConsumer CRD with spec.models and status.models before enabling Fleet-scoped keys")
		}
	}
	return nil
}

var consumerCRDGVR = schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}

func supportsFleetBindings(crd *unstructured.Unstructured) bool {
	versions, _, _ := unstructured.NestedSlice(crd.Object, "spec", "versions")
	for _, raw := range versions {
		v, ok := raw.(map[string]any)
		if !ok || v["name"] != consumersGVR.Version || v["served"] != true {
			continue
		}
		for _, section := range []string{"spec", "status"} {
			props, found, _ := unstructured.NestedMap(v, "schema", "openAPIV3Schema", "properties", section, "properties", "models")
			if !found || props["type"] != "array" {
				return false
			}
			for _, field := range []string{"name", "fleet"} {
				typ, _, _ := unstructured.NestedString(props, "items", "properties", field, "type")
				if typ != "string" {
					return false
				}
			}
			if section == "status" {
				typ, _, _ := unstructured.NestedString(props, "items", "properties", "accepted", "type")
				if typ != "boolean" {
					return false
				}
			}
		}
		return true
	}
	return false
}

func (s *Server) managedKeysActive(ctx context.Context) (bool, error) {
	if s.keyStore == nil || s.cfg.Router.SelfAPIKeysSite == "" {
		return false, nil
	}
	state, err := s.keyStore.KeyMigration(ctx)
	if err != nil {
		return false, err
	}
	if state.Site != "" && state.Site != s.cfg.Router.SelfAPIKeysSite {
		return false, router.ErrMigrationConflict
	}
	return state.Site != "", nil
}

func (s *Server) migratingSessionAuth(r *http.Request) (router.Key, int, string, string) {
	if s.keyStore == nil || s.cfg.Router.SelfAPIKeysSite == "" {
		// The production startup check pins a configured router to the migration site.
		return s.v1SessionAuth(r)
	}
	state, err := s.keyStore.KeyMigration(r.Context())
	if err != nil || (state.Site != "" && state.Site != s.cfg.Router.SelfAPIKeysSite) {
		return router.Key{}, http.StatusServiceUnavailable, "service_unavailable", "API key migration state is unavailable"
	}
	if state.Site == "" {
		return s.v1SessionAuth(r)
	}
	if s.fleetAccess == nil || s.fleetAccess.site.GatewayURL == "" {
		return router.Key{}, http.StatusServiceUnavailable, "service_unavailable", "Managed inference is unavailable"
	}
	return s.managedSessionAuth(r)
}

func (s *Server) mountKeyMigration(mux *http.ServeMux) {
	mux.HandleFunc("GET "+keyMigrationPath, s.handleKeyMigration)
	mux.HandleFunc("POST "+keyMigrationPath, s.handleKeyMigration)
}

func (s *Server) handleKeyMigration(w http.ResponseWriter, r *http.Request) {
	user, _ := r.Context().Value(activeUserKey).(*iam.User)
	actor := selfKeyIdentity(identityFrom(r.Context()), user)
	if actor == nil || !actor.IsSystemMaster() {
		writeError(w, http.StatusForbidden, "API key migration requires a current platform administrator")
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 10*time.Second)
	defer cancel()
	if r.Method == http.MethodPost {
		var in struct {
			Action      string     `json:"action"`
			LegacyUntil *time.Time `json:"legacyUntil"`
		}
		if !decodeGrantInput(w, r, &in) {
			return
		}
		if (in.Action != "start" && in.Action != "retire") || (in.Action == "start") != (in.LegacyUntil != nil) {
			writeError(w, http.StatusBadRequest, "supply action=start with legacyUntil, or action=retire")
			return
		}
		site := s.cfg.Router.SelfAPIKeysSite
		var err error
		if in.Action == "start" {
			if err := s.checkFleetPilot(ctx); err != nil {
				writeError(w, http.StatusConflict, err.Error())
				return
			}
			resolve := s.backendTargets()[s.cfg.Router.Backend]
			if resolve == nil {
				writeError(w, http.StatusConflict, "the overlap requires the existing legacy inference backend")
				return
			}
			if _, err := resolve(ctx); err != nil {
				s.log.Warn("legacy inference backend cannot be resolved for overlap", "err", err)
				writeError(w, http.StatusServiceUnavailable, "legacy inference backend cannot be resolved")
				return
			}
			err = s.keyStore.StartKeyMigration(ctx, site, *in.LegacyUntil)
		} else {
			state, readErr := s.keyStore.KeyMigration(ctx)
			if readErr == nil && state.Site == "" {
				// Direct retirement enables managed inference on an empty site.
				if err := s.checkFleetPilot(ctx); err != nil {
					writeError(w, http.StatusConflict, err.Error())
					return
				}
			}
			if readErr == nil {
				err = s.keyStore.RetireLegacyKeys(ctx, site)
			} else {
				err = readErr
			}
		}
		if err != nil {
			switch {
			case errors.Is(err, router.ErrBadInput):
				writeError(w, http.StatusBadRequest, "legacyUntil must be in the future")
			case errors.Is(err, router.ErrMigrationConflict):
				writeError(w, http.StatusConflict, "the phase or deadline cannot be changed, or legacy keys still require an overlap")
			default:
				s.log.Warn("API key migration update failed", "site", site, "err", err)
				writeError(w, http.StatusServiceUnavailable, "API key migration update failed")
			}
			return
		}
		s.log.Info("API key migration updated", "site", site, "action", in.Action, "actorUID", actor.UID)
	}
	status, err := s.keyStore.KeyMigrationStatus(ctx)
	if err != nil {
		s.log.Warn("API key migration status unavailable", "err", err)
		writeError(w, http.StatusServiceUnavailable, "API key migration state is unavailable")
		return
	}
	writeJSON(w, http.StatusOK, status)
}
