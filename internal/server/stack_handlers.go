package server

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"

	"github.com/modelsphere/console/internal/stackops"
)

// StackOps is the server-side stack and plugin lifecycle executor.
type StackOps interface {
	StartInstall(req stackops.InstallRequest) (stackops.JobStatus, bool, error)
	Status(ctx context.Context) (stackops.StackStatus, error)
	UploadChart(ctx context.Context, data []byte, force bool) (stackops.UploadResult, error)
	InstallPlugin(ctx context.Context, req stackops.PluginInstallRequest) (stackops.PluginInstallResult, error)
	UninstallPlugin(ctx context.Context, release, namespace string) error
}

// SetStackOps installs the in-cluster stack and plugin lifecycle executor.
func (s *Server) SetStackOps(ops StackOps) { s.stackOps = ops }

func (s *Server) mountStackOps(mux *http.ServeMux) {
	if s.stackOps == nil {
		return
	}
	mux.HandleFunc("GET /oapis/console.modelsphere.dev/v1alpha1/stack/status", s.handleStackStatus)
	mux.HandleFunc("POST /oapis/console.modelsphere.dev/v1alpha1/stack/install", s.handleStackInstall)
	mux.HandleFunc("POST /oapis/console.modelsphere.dev/v1alpha1/plugins/upload", s.handlePluginUpload)
	mux.HandleFunc("POST /oapis/console.modelsphere.dev/v1alpha1/plugins/install", s.handlePluginInstall)
	mux.HandleFunc("DELETE /oapis/console.modelsphere.dev/v1alpha1/plugins/{release}", s.handlePluginUninstall)
}

func (s *Server) requireStackAdmin(w http.ResponseWriter, r *http.Request) bool {
	id := identityFrom(r.Context())
	if id == nil {
		writeError(w, http.StatusUnauthorized, "unauthenticated")
		return false
	}
	if !id.IsSystemMaster() {
		writeError(w, http.StatusForbidden, "platform administrator permission required")
		return false
	}
	return true
}

func (s *Server) handleStackStatus(w http.ResponseWriter, r *http.Request) {
	if !s.requireStackAdmin(w, r) {
		return
	}
	status, err := s.stackOps.Status(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, status)
}

func (s *Server) handleStackInstall(w http.ResponseWriter, r *http.Request) {
	if !s.requireStackAdmin(w, r) {
		return
	}
	var req stackops.InstallRequest
	if r.Body != nil {
		dec := json.NewDecoder(io.LimitReader(r.Body, 1<<20))
		if err := dec.Decode(&req); err != nil && err != io.EOF {
			writeError(w, http.StatusBadRequest, "invalid install request: "+err.Error())
			return
		}
	}
	job, started, err := s.stackOps.StartInstall(req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	code := http.StatusAccepted
	if !started {
		code = http.StatusOK
	}
	writeJSON(w, code, job)
}

func (s *Server) handlePluginUpload(w http.ResponseWriter, r *http.Request) {
	if !s.requireStackAdmin(w, r) {
		return
	}
	// Cap archive uploads at 64 MiB to protect Console memory.
	data, err := io.ReadAll(io.LimitReader(r.Body, (64<<20)+1))
	if err != nil {
		writeError(w, http.StatusBadRequest, "read chart archive: "+err.Error())
		return
	}
	if len(data) > 64<<20 {
		writeError(w, http.StatusRequestEntityTooLarge, "chart archive exceeds 64 MiB limit")
		return
	}
	force := strings.EqualFold(r.URL.Query().Get("force"), "true") || r.URL.Query().Get("force") == "1"
	res, err := s.stackOps.UploadChart(r.Context(), data, force)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	writeJSON(w, http.StatusCreated, res)
}

func (s *Server) handlePluginInstall(w http.ResponseWriter, r *http.Request) {
	if !s.requireStackAdmin(w, r) {
		return
	}
	var req stackops.PluginInstallRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, 80<<20))
	if err := dec.Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid plugin install request: "+err.Error())
		return
	}
	res, err := s.stackOps.InstallPlugin(r.Context(), req)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handlePluginUninstall(w http.ResponseWriter, r *http.Request) {
	if !s.requireStackAdmin(w, r) {
		return
	}
	release := r.PathValue("release")
	namespace := r.URL.Query().Get("namespace")
	if err := s.stackOps.UninstallPlugin(r.Context(), release, namespace); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"release": release, "uninstalled": true})
}
