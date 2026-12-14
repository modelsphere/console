package router

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

type ModelAccess struct {
	Name     string `json:"name"`
	FleetUID string `json:"fleetUID"`
}

type ownedKeyView struct {
	keyView
	FleetUIDs []string   `json:"fleetUIDs"`
	Fleets    []KeyFleet `json:"fleets"`
	State     KeyState   `json:"state"`
}

func (rt *Router) fleetView(key Key, scope KeyScope) ownedKeyView {
	view := ownedKeyView{keyView: toView(key, rt.keys.now()), State: key.State, FleetUIDs: make([]string, 0, len(scope.Fleets)), Fleets: scope.Fleets}
	if view.Fleets == nil {
		view.Fleets = []KeyFleet{}
	}
	for _, f := range scope.Fleets {
		view.FleetUIDs = append(view.FleetUIDs, f.FleetUID)
	}
	view.Models = nil
	view.ScopeMode = ""
	view.Revision = scope.Revision
	return view
}

func (rt *Router) scopeView(ctx context.Context, key Key, resources KeyResources) (ownedKeyView, error) {
	var scope KeyScope
	if key.active() {
		if resources == nil {
			return ownedKeyView{}, ErrUnavailable
		}
		var err error
		scope, err = resources.KeyScope(ctx, key)
		if err != nil {
			return ownedKeyView{}, err
		}
	}
	return rt.fleetView(key, scope), nil
}

func (rt *Router) ListOwnKeys(w http.ResponseWriter, r *http.Request, owner KeyOwner, resources KeyResources) {
	keys, err := rt.keys.OwnedKeys(r.Context(), owner)
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	ctx, cancel := context.WithCancelCause(r.Context())
	defer cancel(nil)
	items := make([]ownedKeyView, len(keys))
	jobs := make(chan int)
	var workers sync.WaitGroup
	for range min(4, len(keys)) {
		workers.Go(func() {
			for i := range jobs {
				if ctx.Err() != nil {
					return
				}
				view, err := rt.scopeView(ctx, keys[i], resources)
				if err != nil {
					cancel(err)
					return
				}
				items[i] = view
			}
		})
	}
dispatch:
	for i := range keys {
		select {
		case jobs <- i:
		case <-ctx.Done():
			break dispatch
		}
	}
	close(jobs)
	workers.Wait()
	if err := context.Cause(ctx); err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (rt *Router) GetOwnKey(w http.ResponseWriter, r *http.Request, owner KeyOwner, id string, resources KeyResources) {
	k, err := rt.keys.ownedKey(r.Context(), owner, id)
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	view, err := rt.scopeView(r.Context(), k, resources)
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	if view.Revision > 0 {
		w.Header().Set("ETag", revisionETag(view.Revision))
	}
	writeJSON(w, http.StatusOK, view)
}

func (rt *Router) ListScopeOptions(w http.ResponseWriter, r *http.Request, owner KeyOwner, resources KeyResources) {
	if resources == nil {
		rt.writeOwnKeyError(w, ErrUnavailable)
		return
	}
	items, err := resources.ScopeOptions(r.Context(), owner)
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	if items == nil {
		items = []KeyFleet{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

func (rt *Router) CreateOwnKey(w http.ResponseWriter, r *http.Request, owner KeyOwner, username string, resources KeyResources) {
	var in issuance
	if !decodeKeyInput(w, r, &in) {
		return
	}
	in.Name, in.Description = strings.TrimSpace(in.Name), strings.TrimSpace(in.Description)
	if in.Name == "" || !expiryDays[in.ExpiresInDays] {
		rt.writeOwnKeyError(w, fmt.Errorf("%w: name and a supported expiry are required", ErrBadInput))
		return
	}
	if err := validateFleetUIDs(in.FleetUIDs); err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	requestID := r.Header.Get("Idempotency-Key")
	if strings.TrimSpace(requestID) == "" || len(requestID) > 256 {
		rt.writeOwnKeyError(w, fmt.Errorf("%w: a valid Idempotency-Key is required", ErrBadInput))
		return
	}
	if resources == nil {
		rt.writeOwnKeyError(w, ErrUnavailable)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), time.Minute)
	defer cancel()
	key, value, replay, err := rt.keys.reserveKey(ctx, owner, username, requestID, in, func() error {
		options, err := resources.ScopeOptions(ctx, owner)
		if err != nil {
			return err
		}
		for _, uid := range in.FleetUIDs {
			if !slices.ContainsFunc(options, func(f KeyFleet) bool { return f.FleetUID == uid }) {
				return ErrModelForbidden
			}
		}
		return nil
	})
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	if replay {
		view, err := rt.scopeView(ctx, key, resources)
		if err != nil {
			rt.writeOwnKeyError(w, err)
			return
		}
		if view.Revision > 0 {
			w.Header().Set("ETag", revisionETag(view.Revision))
		}
		writeJSON(w, http.StatusOK, view)
		return
	}
	scope, err := resources.ProvisionKey(ctx, key, value, in.FleetUIDs)
	if err == nil {
		key, err = rt.keys.activateKey(ctx, key, scope.ConsumerUID)
	}
	if err != nil {
		// A committed activation with a lost response must not be compensated as a failed creation.
		cleanup, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Second)
		defer cancel()
		_ = rt.keys.abandonCreation(cleanup, owner, key.ID)
		rt.writeOwnKeyError(w, err)
		return
	}
	view := rt.fleetView(key, scope)
	view.Value = value
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("ETag", revisionETag(view.Revision))
	rt.log.Info("api key created", "id", key.ID, "ownerUID", owner.UID, "site", owner.SiteID)
	writeJSON(w, http.StatusCreated, view)
}

func (rt *Router) EditOwnKey(w http.ResponseWriter, r *http.Request, owner KeyOwner, id string, resources KeyResources) {
	key, err := rt.keys.ownedKey(r.Context(), owner, id)
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	tag := r.Header.Get("If-Match")
	if tag == "" {
		writeError(w, http.StatusPreconditionRequired, "If-Match is required")
		return
	}
	revision, err := strconv.ParseUint(strings.Trim(tag, "\""), 10, 64)
	if err != nil || revision == 0 || tag != revisionETag(revision) {
		writeError(w, http.StatusBadRequest, "If-Match must contain one quoted revision")
		return
	}
	var in struct {
		FleetUIDs []string `json:"fleetUIDs"`
	}
	if !decodeKeyInput(w, r, &in) {
		return
	}
	if err := validateFleetUIDs(in.FleetUIDs); err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	if !key.active() || key.Expired(rt.keys.now()) {
		rt.writeOwnKeyError(w, ErrStaleKey)
		return
	}
	if resources == nil {
		rt.writeOwnKeyError(w, ErrUnavailable)
		return
	}
	scope, err := resources.ReplaceKeyScope(r.Context(), key, revision, in.FleetUIDs)
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	view := rt.fleetView(key, scope)
	w.Header().Set("ETag", revisionETag(view.Revision))
	rt.log.Info("api key scope updated", "id", id, "ownerUID", owner.UID, "revision", view.Revision)
	writeJSON(w, http.StatusOK, view)
}

func (rt *Router) DeleteOwnKey(w http.ResponseWriter, r *http.Request, owner KeyOwner, id string, resources KeyResources) {
	key, err := rt.keys.revokeKey(r.Context(), owner, id)
	if err != nil {
		rt.writeOwnKeyError(w, err)
		return
	}
	if resources != nil {
		ctx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
		defer cancel()
		if err := rt.keys.cleanupKey(ctx, key, resources); err != nil {
			rt.log.Warn("api key cleanup pending", "id", id, "err", err)
		}
	}
	rt.metrics.forget(id)
	rt.log.Info("api key revoked", "id", id, "ownerUID", owner.UID, "site", owner.SiteID)
	w.WriteHeader(http.StatusNoContent)
}

func revisionETag(revision uint64) string { return strconv.Quote(strconv.FormatUint(revision, 10)) }

func decodeKeyInput(w http.ResponseWriter, r *http.Request, in any) bool {
	mediaType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mediaType != "application/json" {
		writeError(w, http.StatusUnsupportedMediaType, "Content-Type must be application/json")
		return false
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(in); err != nil || decoder.Decode(new(any)) != io.EOF {
		writeError(w, http.StatusBadRequest, "invalid key request body")
		return false
	}
	return true
}

func (rt *Router) writeOwnKeyError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, ErrExists), errors.Is(err, errDifferentRequest), errors.Is(err, ErrMigrationInactive):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, ErrBadInput):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, ErrBadScope):
		writeError(w, http.StatusUnprocessableEntity, err.Error())
	case errors.Is(err, ErrModelForbidden):
		writeError(w, http.StatusForbidden, "the requested Fleet is not available for this key")
	case errors.Is(err, ErrNotFound):
		writeError(w, http.StatusNotFound, "API key not found")
	case errors.Is(err, ErrStaleKey):
		writeError(w, http.StatusPreconditionFailed, err.Error())
	default:
		rt.log.Warn("api key resources unavailable", "err", err)
		writeError(w, http.StatusServiceUnavailable, "API key resources are unavailable")
	}
}
