package server

import (
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"net/http"
	"os"
	"strings"

	"github.com/modelsphere/console/internal/iam"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/validation"
)

const fleetAccessPath = routerAPIPrefix + "/sites/{site}/namespaces/{namespace}/fleets/{fleet}"
const fleetCleanupPattern = "POST " + fleetAccessPath + "/access/close"

func (a *fleetAccessService) mount(mux *http.ServeMux) {
	mux.HandleFunc(fleetCleanupPattern, a.manage(func(w http.ResponseWriter, r *http.Request) {
		a.closeAccess(w, r, false)
	}))
}

func (a *fleetAccessService) withCleanupToken(next http.Handler) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(fleetCleanupPattern, func(w http.ResponseWriter, r *http.Request) {
		if !a.validTarget(r) {
			writeError(w, http.StatusNotFound, "Fleet target is outside the configured site")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		a.closeAccess(w, r, true)
	})
	token := os.Getenv(a.site.CleanupTokenEnv)
	if len(token) < 32 {
		return next
	}
	expected := sha256.Sum256([]byte(token))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, pattern := mux.Handler(r)
		if pattern == fleetCleanupPattern {
			values := r.Header.Values("Authorization")
			if len(values) == 1 {
				value, ok := strings.CutPrefix(values[0], "Bearer ")
				if ok {
					got := sha256.Sum256([]byte(value))
					if subtle.ConstantTimeCompare(got[:], expected[:]) == 1 {
						mux.ServeHTTP(w, r)
						return
					}
				}
			}
		}
		next.ServeHTTP(w, r)
	})
}

func (a *fleetAccessService) validTarget(r *http.Request) bool {
	return r.PathValue("site") == a.site.Site && r.PathValue("namespace") == a.site.Namespace && len(validation.IsDNS1123Subdomain(r.PathValue("fleet"))) == 0
}

func (a *fleetAccessService) manage(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, _ := r.Context().Value(activeUserKey).(*iam.User)
		id := selfKeyIdentity(identityFrom(r.Context()), user)
		if id == nil {
			writeError(w, http.StatusUnauthorized, "an active IAM session is required; sign in again")
			return
		}
		if !id.IsSystemMaster() {
			writeError(w, http.StatusForbidden, "Fleet binding cleanup requires a platform administrator")
			return
		}
		if !a.validTarget(r) {
			writeError(w, http.StatusNotFound, "Fleet target is outside the configured site")
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		next(w, r.WithContext(withIdentity(r.Context(), id)))
	}
}

func (a *fleetAccessService) writeAccessError(w http.ResponseWriter, err error) {
	switch {
	case apierrors.IsNotFound(err), errors.Is(err, errWrongFleet):
		writeError(w, http.StatusNotFound, "Fleet not found")
	case errors.Is(err, errFleetClosed):
		writeError(w, http.StatusConflict, err.Error())
	default:
		a.s.log.Warn("Fleet access API unavailable", "site", a.site.Site, "err", err)
		writeError(w, http.StatusServiceUnavailable, "Fleet access is unavailable")
	}
}

func decodeGrantInput(w http.ResponseWriter, r *http.Request, value any) bool {
	contentType, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if contentType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	err := decoder.Decode(value)
	if err == nil {
		err = decoder.Decode(new(any))
		if err == io.EOF {
			return true
		}
	}
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		writeError(w, http.StatusRequestEntityTooLarge, "request too large")
	} else {
		writeError(w, http.StatusBadRequest, "invalid management request body")
	}
	return false
}

func (a *fleetAccessService) closeAccess(w http.ResponseWriter, r *http.Request, delegated bool) {
	var in struct {
		FleetUID   string `json:"fleetUID"`
		DeleteTask string `json:"deleteTaskID"`
		ClusterUID string `json:"clusterUID,omitempty"`
	}
	if !decodeGrantInput(w, r, &in) {
		return
	}
	if in.FleetUID == "" || len(in.FleetUID) > 128 || in.DeleteTask == "" || len(in.DeleteTask) > 128 {
		writeError(w, http.StatusUnprocessableEntity, "fleetUID and deleteTaskID are required")
		return
	}
	if (delegated && in.ClusterUID == "") || len(in.ClusterUID) > 128 {
		writeError(w, http.StatusUnprocessableEntity, "clusterUID is required for delegated cleanup")
		return
	}
	if err := a.closeFleetAccess(r.Context(), r.PathValue("fleet"), in.FleetUID, in.DeleteTask, in.ClusterUID); err != nil {
		a.writeAccessError(w, err)
		return
	}
	actor := "fleetd"
	if !delegated {
		actor = identityFrom(r.Context()).UID
	}
	a.s.log.Info("Fleet grant cleanup completed", "site", a.site.Site, "fleetUID", in.FleetUID, "taskID", in.DeleteTask, "actor", actor)
	w.WriteHeader(http.StatusNoContent)
}
