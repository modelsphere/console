package router

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"
)

// ManagedAccess authorizes the live owner and resolves grants visible to their
// current credential. It provides a per-consumer target for the requested alias.
type ManagedAccess interface {
	ValidateKeyOwner(context.Context, Key) error
	Models(context.Context, Key) ([]string, error)
	ResolveModel(context.Context, Key, string) (*Target, error)
}

var (
	ErrModelForbidden = errors.New("model access denied")
	ErrModelPending   = errors.New("model awaiting gateway confirmation")
)

func (rt *Router) serveManaged(ctx context.Context, w http.ResponseWriter, r *http.Request, key Key, body []byte) {
	if _, ok := r.Header[http.CanonicalHeaderKey(RouteHeader)]; ok {
		rt.reject(w, "invalid_route", http.StatusBadRequest, "invalid_request_error", "invalid_route", "Managed inference does not accept a fixed route")
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		if id, ok := modelPath(r.URL.Path); ok {
			rt.serveManagedModels(ctx, w, key, id)
			return
		}
	}
	if r.Method != http.MethodPost || !managedInferencePath(r.URL.Path) {
		rt.reject(w, "unsupported_endpoint", http.StatusNotFound, "invalid_request_error", "unsupported_endpoint", "Unsupported managed inference endpoint")
		return
	}

	model := managedRequestModel(r, body)
	if model == "" {
		rt.reject(w, "invalid_model", http.StatusBadRequest, "invalid_request_error", "invalid_model", "The request must be JSON with exactly one nonempty model")
		return
	}
	target, err := rt.managed.ResolveModel(ctx, key, model)
	status := http.StatusServiceUnavailable
	fleetUID := ""
	switch {
	case ctx.Err() != nil:
		rt.managedUnavailable(w, ctx.Err())
	case errors.Is(err, ErrModelForbidden):
		status = http.StatusForbidden
		rt.reject(w, "model_not_allowed", http.StatusForbidden, "permission_error", "model_not_allowed", "The credential cannot use this model")
	case errors.Is(err, ErrModelPending):
		rt.reject(w, "model_sync_pending", http.StatusServiceUnavailable, "server_error", "model_sync_pending", "The model is awaiting gateway confirmation")
	case err != nil:
		rt.managedUnavailable(w, err)
	default:
		fleetUID = target.FleetUID
		status = rt.forward(w, r, key, model, target)
	}
	rt.log.Info("managed inference", "userUID", key.OwnerUID, "keyID", key.ID, "model", model, "fleetUID", fleetUID, "status", status)
}

func modelObject(id string) map[string]string {
	return map[string]string{"id": id, "object": "model", "owned_by": "modelsphere"}
}

func (rt *Router) serveManagedModels(ctx context.Context, w http.ResponseWriter, key Key, id string) {
	if id != "" {
		_, err := rt.managed.ResolveModel(ctx, key, id)
		switch {
		case ctx.Err() != nil:
			rt.managedUnavailable(w, ctx.Err())
		case errors.Is(err, ErrModelForbidden), errors.Is(err, ErrModelPending):
			rt.reject(w, "unknown_model", http.StatusNotFound, "invalid_request_error", "model_not_found", fmt.Sprintf("The model %q does not exist", id))
		case err != nil:
			rt.managedUnavailable(w, err)
		default:
			writeJSON(w, http.StatusOK, modelObject(id))
			rt.metrics.requests.WithLabelValues(key.ID, key.Name, id, "200").Inc()
		}
		return
	}
	models, err := rt.managed.Models(ctx, key)
	if err = errors.Join(err, ctx.Err()); err != nil {
		rt.managedUnavailable(w, err)
		return
	}
	visible := make([]map[string]string, 0, len(models))
	for _, id := range models {
		visible = append(visible, modelObject(id))
	}
	writeJSON(w, http.StatusOK, map[string]any{"object": "list", "data": visible})
	rt.metrics.requests.WithLabelValues(key.ID, key.Name, "", "200").Inc()
}

func (rt *Router) managedUnavailable(w http.ResponseWriter, err error) {
	rt.log.Warn("managed inference state unavailable", "err", err)
	rt.reject(w, "managed_unavailable", http.StatusServiceUnavailable, "server_error", "service_unavailable", "Model authorization cannot be checked right now")
}

func managedInferencePath(path string) bool {
	switch path {
	case "/v1/chat/completions", "/v1/completions", "/v1/embeddings", "/v1/messages", "/v1/rerank", "/v1/responses":
		return true
	}
	return false
}

// Parse the model exactly once and send the original JSON. Reject duplicate
// and differently cased model keys so consumers cannot disagree on the alias.
func managedRequestModel(r *http.Request, body []byte) string {
	mediaType, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	charset := strings.ToLower(params["charset"])
	encoding := strings.ToLower(r.Header.Get("Content-Encoding"))
	if mediaType != "application/json" || (charset != "" && charset != "utf-8") ||
		(encoding != "" && encoding != "identity") || !utf8.Valid(body) || !json.Valid(body) {
		return ""
	}

	dec := json.NewDecoder(bytes.NewReader(body))
	open, _ := dec.Token()
	if open != json.Delim('{') {
		return ""
	}
	var model string
	for dec.More() {
		key, _ := dec.Token()
		name, ok := key.(string)
		if !ok {
			return ""
		}
		var raw json.RawMessage
		if err := dec.Decode(&raw); err != nil {
			return ""
		}
		if !strings.EqualFold(name, "model") {
			continue
		}
		if name != "model" || model != "" || json.Unmarshal(raw, &model) != nil || model == "" {
			return ""
		}
	}
	query, err := url.ParseQuery(r.URL.RawQuery)
	if err != nil {
		return ""
	}
	for name := range query {
		if strings.EqualFold(name, "model") {
			return ""
		}
	}
	return model
}

// Forward the inputs supported by managed inference. Identity, authentication
// and gateway routing headers are set exclusively by Console and Higress.
func managedHeaders(in http.Header) http.Header {
	out := make(http.Header)
	for _, name := range []string{"Accept", "Anthropic-Beta", "Anthropic-Version", "User-Agent", "X-Session-Id"} {
		for _, value := range in.Values(name) {
			out.Add(name, value)
		}
	}
	out.Set("Content-Type", "application/json")
	return out
}
