// Package server is console's HTTP surface: the identity endpoints it owns
// (/oauth, /api/iam, /api/me), the auth middleware that guards them, the
// router's /v1 and key management, and the reverse proxy that federates
// everything else to backends like swissd.
package server

import (
	"context"
	"encoding/json"
	"io/fs"
	"log/slog"
	"net/http"
	"sync"
	"sync/atomic"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/pluginregistry"
	"github.com/modelsphere/console/internal/router"
)

type Server struct {
	cfg     *config.Config
	kube    *cluster.Kube
	log     *slog.Logger
	version string
	web     fs.FS

	authn  *iam.Authenticator
	signer *iam.Signer
	store  *iam.Store
	authz  *iam.Authorizer

	router           *router.Router
	keyStore         *router.Store
	fleetAccess      *fleetAccessService
	registry         *prometheus.Registry
	models           *modelIndex
	gatewayTransport http.RoundTripper

	targetsOnce sync.Once
	targets     map[string]targetResolver

	draining          atomic.Bool
	plugins           PluginRegistry
	stackOps          StackOps
	proxyTransports   transportPool
	sessionRouterOnce sync.Once
	sessionRouter     *router.Router
}

// PluginRegistry is the read side of plugin registrations. The running Console
// uses pluginregistry.Registry; tests supply a static snapshot.
type PluginRegistry interface {
	Entries() []*pluginregistry.Entry
	StandaloneRoutes() []pluginregistry.Route
	Ready() bool
	Run(context.Context)
}

func New(cfg *config.Config, kube *cluster.Kube, log *slog.Logger, version string) *Server {
	reg := prometheus.NewRegistry()
	reg.MustRegister(collectors.NewGoCollector(), collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}))
	gwTransport := cluster.NewServiceTransport(kube, nil)
	return &Server{cfg: cfg, kube: kube, log: log, version: version, registry: reg, gatewayTransport: gwTransport, models: newModelIndex(log, gwTransport)}
}

// SetWeb installs the SPA filesystem. Without one, console is API only.
func (s *Server) SetWeb(f fs.FS) { s.web = f }

// SetPluginRegistry installs the CR-backed registration observer.
func (s *Server) SetPluginRegistry(registry PluginRegistry) { s.plugins = registry }

// SetIAM installs the identity kernel: the user store, the token signer, and
// the login authenticator. Without it, /oauth and /api/iam are unavailable and
// every /api/* request is rejected.
func (s *Server) SetIAM(store *iam.Store, signer *iam.Signer, authn *iam.Authenticator, authz *iam.Authorizer) {
	s.store, s.signer, s.authn, s.authz = store, signer, authn, authz
}

// EnableRouter serves /v1 with the keys in store, forwarding to the backend the
// config's router section names, and /api/router for managing the keys.
func (s *Server) EnableRouter(store *router.Store) {
	maxBody := s.cfg.Router.MaxBodyBytes
	if maxBody <= 0 {
		maxBody = config.DefaultMaxBodyBytes
	}
	s.keyStore = store
	var backend router.Backend
	if resolve := s.backendTargets()[s.cfg.Router.Backend]; resolve != nil {
		backend = routerBackend{s: s, name: s.cfg.Router.Backend, resolve: resolve}
	}
	s.router = router.New(store, backend, maxBody, s.log, s.registry)
	if site := s.cfg.Router.FleetAccess; site != nil && s.kube.Typed() != nil {
		s.fleetAccess = newFleetAccess(s, *site)
	}
	if s.cfg.Router.SelfAPIKeysSite != "" {
		s.router.SetManagedSite(s.cfg.Router.SelfAPIKeysSite)
		if s.fleetAccess != nil && s.fleetAccess.site.GatewayURL != "" {
			gateway, err := s.fleetAccess.site.InferenceGateway()
			if err == nil {
				s.router.SetManagedAccess(managedFleetAccess{fleetAccessService: s.fleetAccess, gateway: gateway})
			} else {
				s.log.Error("managed inference gateway configuration is invalid", "err", err)
			}
		}
	}
	s.router.SetSessionAuth(s.migratingSessionAuth)
	s.router.SetTransport(s.gatewayTransport)
}

// MetricsHandler serves the Prometheus metrics, on their own listener.
func (s *Server) MetricsHandler() http.Handler {
	return promhttp.HandlerFor(s.registry, promhttp.HandlerOpts{})
}

// Handler builds the mux and wraps it in the middleware chain. Auth runs inside
// logging and recovery, so an auth rejection is still logged and a panic in it
// cannot take the process down.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", s.handleHealthz)
	mux.HandleFunc("GET /readyz", s.handleReadyz)
	mux.HandleFunc("GET /plugins/index.json", s.handlePluginIndex)
	mux.HandleFunc("GET /plugins/{group}/{apiVersion}/{name}/{hash}/{asset...}", s.handleContentAddressedPluginAsset)
	mux.HandleFunc("GET /plugins/{id}", http.NotFound)
	mux.HandleFunc("GET /plugins/{id}/{asset...}", s.handlePluginAsset)
	mux.HandleFunc("/plugins", http.NotFound)
	mux.HandleFunc("/plugins/", http.NotFound)

	if s.authn != nil {
		mux.HandleFunc("POST /oauth/token", s.handleToken)
		mux.HandleFunc("GET /oapis/console.modelsphere.dev/v1alpha1/me", s.handleMe)
		mux.HandleFunc("GET /oapis/console.modelsphere.dev/v1alpha1/capabilities", s.handleCapabilities)
		mux.HandleFunc("POST /oapis/console.modelsphere.dev/v1alpha1/me/password", s.handleChangeOwnPassword)

		mux.HandleFunc("GET /oapis/iam.theriseunion.io/v1alpha1/users", s.handleListUsers)
		mux.HandleFunc("POST /oapis/iam.theriseunion.io/v1alpha1/users", s.handleCreateUser)
		mux.HandleFunc("GET /oapis/iam.theriseunion.io/v1alpha1/users/{name}", s.handleGetUser)
		mux.HandleFunc("PUT /oapis/iam.theriseunion.io/v1alpha1/users/{name}", s.handleUpdateUser)
		mux.HandleFunc("DELETE /oapis/iam.theriseunion.io/v1alpha1/users/{name}", s.handleDeleteUser)

		mux.HandleFunc("GET /oapis/iam.theriseunion.io/v1alpha1/iamroles", s.handleListRoles)
		mux.HandleFunc("POST /oapis/iam.theriseunion.io/v1alpha1/iamroles", s.handleCreateRole)
		mux.HandleFunc("GET /oapis/iam.theriseunion.io/v1alpha1/iamroles/{name}", s.handleGetRole)
		mux.HandleFunc("PUT /oapis/iam.theriseunion.io/v1alpha1/iamroles/{name}", s.handleUpdateRole)
		mux.HandleFunc("DELETE /oapis/iam.theriseunion.io/v1alpha1/iamroles/{name}", s.handleDeleteRole)

		mux.HandleFunc("GET /oapis/iam.theriseunion.io/v1alpha1/iamrolebindings", s.handleListRoleBindings)
		mux.HandleFunc("POST /oapis/iam.theriseunion.io/v1alpha1/iamrolebindings", s.handleCreateRoleBinding)
		mux.HandleFunc("DELETE /oapis/iam.theriseunion.io/v1alpha1/iamrolebindings/{name}", s.handleDeleteRoleBinding)

		mux.HandleFunc("GET /oapis/iam.theriseunion.io/v1alpha1/loginrecords", s.handleListLoginRecords)
		s.mountStackOps(mux)

		// Control-plane backends are served exclusively via ReverseProxy CRs;
		// inference data plane is unified under /v1/* with router metadata under
		// /oapis/router.modelsphere.dev/v1alpha1/*.
		s.mountRouterMetadata(mux)
		s.mountWorkload(mux)

		if s.router != nil {
			s.mountRouter(mux)
			if s.fleetAccess != nil {
				s.fleetAccess.mount(mux)
			}
		} else if inf := s.sessionInferenceRouter(); inf != nil {
			mux.Handle("/v1/", inf)
		}
	}

	if s.web != nil {
		// Method-less on purpose: "GET /" next to a method-less backend prefix
		// is an ambiguous pair that ServeMux refuses. spa enforces GET/HEAD.
		mux.HandleFunc("/", s.spa)
	}
	handler := s.authenticate(s.requirePasswordReset(s.pluginBackends(pluginPaths(mux))))
	if s.fleetAccess != nil && s.fleetAccess.site.CleanupTokenEnv != "" {
		handler = s.fleetAccess.withCleanupToken(handler)
	}
	return s.recover(s.logRequests(s.skipAuthReverseProxies(handler)))
}

func (s *Server) Run(ctx context.Context) error {
	if s.plugins != nil {
		go s.plugins.Run(ctx)
	}
	if s.fleetAccess != nil && s.cfg.Router.SelfAPIKeysSite != "" {
		go s.runKeyMaintenance(ctx)
	}
	srv := &http.Server{
		Addr:              s.cfg.Server.Addr,
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       60 * time.Second,
	}
	errc := make(chan error, 2)
	go func() {
		s.log.Info("console listening", "addr", s.cfg.Server.Addr, "version", s.version)
		if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			errc <- err
		}
	}()
	if addr := s.cfg.Server.MetricsAddr; addr != "" && addr != "off" {
		metrics := &http.Server{Addr: addr, Handler: s.MetricsHandler(), ReadHeaderTimeout: 10 * time.Second}
		go func() {
			s.log.Info("metrics listening", "addr", addr)
			if err := metrics.ListenAndServe(); err != nil && err != http.ErrServerClosed {
				errc <- err
			}
		}()
		defer metrics.Close()
	}
	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
		// Fail readiness first and give the endpoints controller time to take
		// this pod out, then let in-flight generations finish.
		s.draining.Store(true)
		s.log.Info("draining", "delay", drainDelay, "grace", shutdownGrace)
		time.Sleep(drainDelay)
		down, cancel := context.WithTimeout(context.WithoutCancel(ctx), shutdownGrace)
		defer cancel()
		return srv.Shutdown(down)
	}
}

// The chart's terminationGracePeriodSeconds has to exceed their sum.
const (
	drainDelay    = 5 * time.Second
	shutdownGrace = 60 * time.Second
)

func (s *Server) handleHealthz(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok", "version": s.version})
}

func (s *Server) handleReadyz(w http.ResponseWriter, r *http.Request) {
	if s.plugins != nil && !s.plugins.Ready() {
		writeError(w, http.StatusServiceUnavailable, "loading plugin registrations")
		return
	}
	if s.draining.Load() {
		writeError(w, http.StatusServiceUnavailable, "draining")
		return
	}
	s.handleHealthz(w, r)
}

func (s *Server) logRequests(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		s.log.Info("request", "method", r.Method, "path", r.URL.Path,
			"status", rec.status, "ms", time.Since(start).Milliseconds())
	})
}

func (s *Server) recover(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() {
			if v := recover(); v != nil {
				if v == http.ErrAbortHandler {
					panic(v)
				}
				s.log.Error("panic", "path", r.URL.Path, "value", v)
				writeError(w, http.StatusInternalServerError, "internal error")
			}
		}()
		next.ServeHTTP(w, r)
	})
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

// Unwrap lets ResponseController preserve WebSocket upgrades through logging.
func (r *statusRecorder) Unwrap() http.ResponseWriter { return r.ResponseWriter }

func (r *statusRecorder) WriteHeader(code int) {
	r.status = code
	r.ResponseWriter.WriteHeader(code)
}

// Flush forwards to the wrapped writer. Wrapping hid http.Flusher from the
// reverse proxy, whose type assertion then failed: every SSE frame and chunked
// progress update waited for the handler to return, which for a streaming model
// means the whole answer arrives at once -- or, on a long generation, not at all.
func (r *statusRecorder) Flush() {
	if f, ok := r.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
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
