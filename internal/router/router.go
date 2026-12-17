package router

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httputil"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// Target is where /v1 goes and the credential it carries there.
type Target struct {
	FleetUID string
	URL      url.URL
	Header   string
	Key      string
}

// Backend is what /v1 forwards to: the models it serves, and where a request for
// one of them goes. A gateway with one route per model answers per model.
type Backend interface {
	Models(ctx context.Context) ([]string, error)
	// Target for model; "" is a request that names none.
	Target(ctx context.Context, model string) (*Target, error)
}

// RouteBackend is an optional extension of Backend that pins a request to a
// named gateway route (used by Playground when two deployments share a model).
type RouteBackend interface {
	Backend
	TargetRoute(ctx context.Context, route string) (*Target, error)
}

// RouteHeader names a specific gateway route on /v1 requests. It is stripped
// before forwarding upstream.
const RouteHeader = "X-ModelSphere-Route"

// SessionAuth authenticates a logged-in Console user on /v1 when no API key is
// presented (matching GPUStack's unified /v1 session + API key model).
// On success it returns a synthetic Key and status == 0; on failure it returns
// the HTTP status, OpenAI error code, and message.
type SessionAuth func(r *http.Request) (key Key, status int, code, message string)

var (
	ErrUnknownModel  = errors.New("model not served")
	ErrModelNotReady = errors.New("model not ready")
	ErrNoModel       = errors.New("request names no model")
	ErrUnknownRoute  = errors.New("route not served")
)

// Router serves /v1: the caller's API key (or an authorized Console session
// when no API key is sent) is checked here and replaced by the backend's own
// credential, so the gateway keeps one key and needs no change.
// Errors use the OpenAI envelope, since the callers are SDKs.
type Router struct {
	keys        *Store
	backend     Backend
	managed     ManagedAccess
	maxBody     int64
	log         *slog.Logger
	metrics     *metrics
	proxy       *httputil.ReverseProxy
	sessionAuth SessionAuth
	site        string
}

// New builds a router; a nil backend answers 503 for every call.
func New(keys *Store, backend Backend, maxBody int64, log *slog.Logger, reg prometheus.Registerer) *Router {
	rt := &Router{keys: keys, backend: backend, maxBody: maxBody, log: log, metrics: newMetrics(reg)}
	rt.proxy = rt.newProxy()
	return rt
}

// SetSessionAuth enables Console session authentication on /v1 when the caller
// does not present an API key.
func (rt *Router) SetSessionAuth(fn SessionAuth) {
	rt.sessionAuth = fn
}

func (rt *Router) SetManagedAccess(access ManagedAccess) {
	rt.managed = access
}

func (rt *Router) SetManagedSite(site string) {
	rt.site = site
}

// SetTransport sets the RoundTripper used to forward inference requests to the
// gateway (for example, a cluster service tunnel in local kubeconfig mode).
func (rt *Router) SetTransport(transport http.RoundTripper) {
	if transport != nil {
		rt.proxy.Transport = transport
	}
}

// call is what the handler decided, for the proxy to act on.
type call struct {
	target  *Target
	managed bool
}

type callKey struct{}

func callFrom(ctx context.Context) *call {
	c, _ := ctx.Value(callKey{}).(*call)
	return c
}

func (rt *Router) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	ctx, cancel := context.WithTimeout(r.Context(), 5*time.Second)
	defer cancel()
	authRequest := r.WithContext(ctx)
	key, isSession, ok := rt.authenticate(w, authRequest)
	if !ok {
		return
	}
	if !isSession {
		rt.metrics.lastRequest.WithLabelValues(key.ID, key.Name).SetToCurrentTime()
	}

	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, rt.maxBody))
	if err != nil {
		var tooLarge *http.MaxBytesError
		if errors.As(err, &tooLarge) {
			rt.reject(w, "too_large", http.StatusRequestEntityTooLarge, "invalid_request_error", "request_too_large",
				fmt.Sprintf("Request body exceeds %d bytes", tooLarge.Limit))
			return
		}
		rt.reject(w, "unreadable", http.StatusBadRequest, "invalid_request_error", "", "Request body could not be read")
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	r.Header.Set("Content-Length", strconv.Itoa(len(body)))

	if err := ctx.Err(); err != nil {
		rt.managedUnavailable(w, err)
		return
	}
	if key.hasOwner() {
		if rt.managed == nil {
			rt.reject(w, "managed_unavailable", http.StatusServiceUnavailable, "server_error", "service_unavailable", "Managed inference is unavailable")
			return
		}
		rt.serveManaged(authRequest.Context(), w, r, key, body)
		return
	}
	if rt.backend == nil {
		rt.reject(w, "no_backend", http.StatusServiceUnavailable, "server_error", "service_unavailable", "No inference backend is configured")
		return
	}
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		if id, ok := modelPath(r.URL.Path); ok {
			rt.serveModels(w, r, key, id)
			return
		}
	}

	model := modelOf(body)
	if msg := modelDenied(key, model); msg != "" {
		rt.reject(w, "model_not_allowed", http.StatusForbidden, "permission_error", "model_not_allowed", msg)
		return
	}

	var target *Target
	if wantRoute := strings.TrimSpace(r.Header.Get(RouteHeader)); wantRoute != "" {
		r.Header.Del(RouteHeader)
		if rb, ok := rt.backend.(RouteBackend); ok {
			target, err = rb.TargetRoute(r.Context(), wantRoute)
		} else {
			target, err = rt.backend.Target(r.Context(), model)
		}
	} else {
		target, err = rt.backend.Target(r.Context(), model)
	}
	switch {
	case errors.Is(err, ErrUnknownRoute):
		rt.reject(w, "unknown_route", http.StatusBadRequest, "invalid_request_error", "invalid_route", "Requested route is not served by the inference gateway")
		return
	case errors.Is(err, ErrUnknownModel):
		rt.reject(w, "unknown_model", http.StatusNotFound, "invalid_request_error", "model_not_found", fmt.Sprintf("The model %q does not exist", model))
		return
	case errors.Is(err, ErrModelNotReady):
		rt.reject(w, "model_not_ready", http.StatusServiceUnavailable, "server_error", "model_not_ready", fmt.Sprintf("The model %q exists but has no ready instances yet", model))
		return
	case errors.Is(err, ErrNoModel):
		rt.reject(w, "no_model", http.StatusBadRequest, "invalid_request_error", "", "The request names no model")
		return
	case err != nil:
		rt.log.Warn("inference backend unresolved", "err", err)
		rt.reject(w, "no_backend", http.StatusBadGateway, "server_error", "bad_gateway", "Inference gateway is unavailable")
		return
	}

	rt.forward(w, r, key, model, target)
}

func (rt *Router) forward(w http.ResponseWriter, r *http.Request, key Key, model string, target *Target) int {
	c := &call{target: target, managed: key.hasOwner()}
	sw := &statusWriter{ResponseWriter: w, status: http.StatusOK}
	rt.proxy.ServeHTTP(sw, r.WithContext(context.WithValue(r.Context(), callKey{}, c)))
	// The model label comes from a request the gateway accepted, so a caller
	// cannot mint series by naming models that do not exist.
	if sw.status >= 300 {
		model = ""
	}
	rt.metrics.requests.WithLabelValues(key.ID, key.Name, model, strconv.Itoa(sw.status)).Inc()
	return sw.status
}

func (rt *Router) authenticate(w http.ResponseWriter, r *http.Request) (Key, bool, bool) {
	if len(r.Header.Values("Authorization")) > 1 {
		rt.reject(w, "invalid_key", http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "Invalid API key")
		return Key{}, false, false
	}
	rawKey := apiKeyOf(r)
	if _, _, isKeyFormat := Parse(rawKey); isKeyFormat {
		if rt.keys == nil {
			rt.reject(w, "invalid_key", http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "Invalid API key")
			return Key{}, false, false
		}
		key, migration, err := rt.keys.VerifyCurrent(r.Context(), rawKey)
		if err == nil {
			switch {
			case migration.Site != "" && rt.site != migration.Site:
				err = ErrInvalid
			case key.hasOwner():
				if rt.managed == nil || migration.Site == "" {
					err = ErrInvalid
				} else {
					err = rt.managed.ValidateKeyOwner(r.Context(), key)
				}
			}
		}
		switch {
		case errors.Is(err, ErrExpired):
			rt.reject(w, "expired", http.StatusUnauthorized, "invalid_request_error", "expired_api_key", "API key has expired")
			return Key{}, false, false
		case errors.Is(err, ErrInvalid):
			rt.reject(w, "invalid_key", http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "Invalid API key")
			return Key{}, false, false
		case err != nil:
			rt.log.Error("api keys unavailable", "err", err)
			rt.reject(w, "keys_unavailable", http.StatusServiceUnavailable, "server_error", "service_unavailable", "API keys cannot be checked right now")
			return Key{}, false, false
		}
		return key, false, true
	}

	if rt.sessionAuth != nil {
		key, status, code, msg := rt.sessionAuth(r)
		if status == 0 {
			return key, true, true
		}
		typ := "invalid_request_error"
		reason := "invalid_key"
		if status == http.StatusForbidden {
			typ = "permission_error"
			reason = "session_forbidden"
		} else if status >= http.StatusInternalServerError {
			typ = "server_error"
			reason = "session_error"
		}
		rt.reject(w, reason, status, typ, code, msg)
		return Key{}, false, false
	}

	rt.reject(w, "invalid_key", http.StatusUnauthorized, "invalid_request_error", "invalid_api_key", "Invalid API key")
	return Key{}, false, false
}

func (rt *Router) reject(w http.ResponseWriter, reason string, status int, typ, code, message string) {
	rt.metrics.rejected.WithLabelValues(reason).Inc()
	openAIError(w, status, typ, code, message)
}

func modelOf(body []byte) string {
	var req struct {
		Model string `json:"model"`
	}
	_ = json.Unmarshal(body, &req)
	return req.Model
}

// modelDenied is why a key limited to some models may not make this request, or
// "". A request that names no model (multipart, files, batches) is outside what
// such a key can be checked against, so it is refused rather than let through.
func modelDenied(key Key, model string) string {
	switch {
	case key.ScopeMode != ScopeSelected && len(key.Models) == 0:
		return ""
	case model == "":
		return "This API key is limited to certain models, and the request names none"
	case !key.Allows(model):
		return fmt.Sprintf("This API key may not use model %q", model)
	}
	return ""
}

// modelPath matches /v1/models and /v1/models/<id>, which the router answers
// itself: the models may live on several routes, none of which lists them all.
func modelPath(path string) (id string, ok bool) {
	rest, ok := strings.CutPrefix(path, "/v1/models")
	switch {
	case !ok:
		return "", false
	case rest == "" || rest == "/":
		return "", true
	case strings.HasPrefix(rest, "/"):
		return strings.TrimPrefix(rest, "/"), true
	}
	return "", false
}

// serveModels lists the models the key may use, or describes one.
func (rt *Router) serveModels(w http.ResponseWriter, r *http.Request, key Key, id string) {
	models, err := rt.backend.Models(r.Context())
	if err != nil {
		rt.log.Warn("model list unavailable", "err", err)
		rt.reject(w, "no_backend", http.StatusBadGateway, "server_error", "bad_gateway", "Inference gateway is unavailable")
		return
	}
	var visible []map[string]string
	for _, m := range models {
		if key.Allows(m) {
			visible = append(visible, map[string]string{"id": m, "object": "model", "owned_by": "modelsphere"})
		}
	}
	if id == "" {
		if visible == nil {
			visible = []map[string]string{}
		}
		writeJSON(w, http.StatusOK, map[string]any{"object": "list", "data": visible})
		rt.metrics.requests.WithLabelValues(key.ID, key.Name, "", "200").Inc()
		return
	}
	for _, m := range visible {
		if m["id"] == id {
			writeJSON(w, http.StatusOK, m)
			rt.metrics.requests.WithLabelValues(key.ID, key.Name, id, "200").Inc()
			return
		}
	}
	if !key.Allows(id) {
		rt.reject(w, "model_not_allowed", http.StatusForbidden, "permission_error", "model_not_allowed", fmt.Sprintf("This API key may not use model %q", id))
		return
	}
	rt.reject(w, "unknown_model", http.StatusNotFound, "invalid_request_error", "model_not_found", fmt.Sprintf("The model %q does not exist", id))
}

// unresolved stands in for a request that reached the proxy without a target: it
// has to fail to connect rather than go anywhere.
var unresolved = &Target{URL: url.URL{Scheme: "http", Host: "router-without-target.invalid"}}

func (rt *Router) newProxy() *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			target := unresolved
			c := callFrom(pr.In.Context())
			if c != nil && c.target != nil {
				target = c.target
			}
			pr.Out.URL.RawPath = ""
			pr.SetURL(&target.URL)
			if c != nil && c.managed {
				pr.Out.Header = managedHeaders(pr.In.Header)
			}
			pr.SetXForwarded()
			for k := range pr.Out.Header {
				if strings.HasPrefix(http.CanonicalHeaderKey(k), "X-Remote-") {
					pr.Out.Header.Del(k)
				}
			}
			pr.Out.Header.Del("Cookie")
			pr.Out.Header.Del("Authorization")
			if target.Key != "" {
				pr.Out.Header.Set(target.Header, target.Key)
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			if resp.Request != nil {
				if c := callFrom(resp.Request.Context()); c != nil && c.managed {
					resp.Header.Del("Set-Cookie")
				}
			}
			resp.Header.Del("X-Console-Auth-Error")
			resp.Header.Set("Cache-Control", "no-store")
			return nil
		},
		FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			rt.log.Warn("inference backend unreachable", "path", r.URL.Path, "err", err)
			openAIError(w, http.StatusBadGateway, "server_error", "bad_gateway", "Inference gateway is unreachable")
		},
	}
}

func apiKeyOf(r *http.Request) string {
	scheme, value, ok := strings.Cut(r.Header.Get("Authorization"), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return ""
	}
	return strings.TrimSpace(value)
}

func openAIError(w http.ResponseWriter, status int, typ, code, message string) {
	body := map[string]any{"message": message, "type": typ, "code": nil}
	if code != "" {
		body["code"] = code
	}
	writeJSON(w, status, map[string]any{"error": body})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]string{"error": msg})
}

// statusWriter records the status the proxy answered with; Unwrap keeps the
// proxy's flushes reaching the connection.
type statusWriter struct {
	http.ResponseWriter
	status int
	wrote  bool
}

func (w *statusWriter) WriteHeader(code int) {
	if !w.wrote {
		w.status, w.wrote = code, true
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *statusWriter) Write(b []byte) (int, error) {
	w.wrote = true
	return w.ResponseWriter.Write(b)
}

func (w *statusWriter) Flush() {
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *statusWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
