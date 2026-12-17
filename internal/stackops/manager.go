package stackops

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/Masterminds/semver/v3"
	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/pluginpackage"
	"github.com/modelsphere/console/internal/stack"
	"gopkg.in/yaml.v3"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	sigyaml "sigs.k8s.io/yaml"
)

var (
	pluginGVR       = schema.GroupVersionResource{Group: "modelsphere.dev", Version: "v1alpha1", Resource: "plugins"}
	reverseProxyGVR = schema.GroupVersionResource{Group: "iam.theriseunion.io", Version: "v1alpha1", Resource: "reverseproxies"}
	crdGVR          = schema.GroupVersionResource{Group: "apiextensions.k8s.io", Version: "v1", Resource: "customresourcedefinitions"}
)

// Manager executes stack and plugin Helm lifecycle operations inside the cluster,
// talking directly to the in-cluster ChartMuseum ClusterIP without port-forwarding.
type Manager struct {
	kube           *cluster.Kube
	cfg            config.Platform
	consoleVersion string
	log            *slog.Logger
	httpClient     *http.Client

	mu  sync.Mutex
	job *JobStatus
}

// InstallRequest configures a full open-source stack installation inside Console.
type InstallRequest struct {
	Mirror             string            `json:"mirror,omitempty"`
	ChartRepo          string            `json:"chartRepo,omitempty"`
	Registry           string            `json:"registry,omitempty"`
	InferenceNamespace string            `json:"inferenceNamespace,omitempty"`
	BOMYAML            string            `json:"bomYAML,omitempty"`
	VersionsYAML       string            `json:"versionsYAML,omitempty"`
	Site               *stack.SiteConfig `json:"site,omitempty"`
}

// StepStatus tracks progress of one BOM component inside an install job.
type StepStatus struct {
	Component string `json:"component"`
	Chart     string `json:"chart"`
	Version   string `json:"version"`
	Namespace string `json:"namespace"`
	Phase     string `json:"phase"` // pending | installing | succeeded | failed
	Message   string `json:"message,omitempty"`
}

// JobStatus is the observable state of the current or most recent stack install job.
type JobStatus struct {
	ID         string       `json:"id"`
	BOMVersion string       `json:"bomVersion"`
	Namespace  string       `json:"namespace"`
	Phase      string       `json:"phase"` // running | succeeded | failed
	Error      string       `json:"error,omitempty"`
	OwnerPod   string       `json:"ownerPod,omitempty"`
	StartedAt  time.Time    `json:"startedAt"`
	UpdatedAt  time.Time    `json:"updatedAt"`
	FinishedAt *time.Time   `json:"finishedAt,omitempty"`
	Steps      []StepStatus `json:"steps"`
}

// ReleaseSummary mirrors `helm list -o json`.
type ReleaseSummary struct {
	Name      string `json:"name"`
	Namespace string `json:"namespace"`
	Status    string `json:"status"`
	Chart     string `json:"chart"`
}

// PluginSummary summarizes one Plugin CR state.
type PluginSummary struct {
	Name        string `json:"name"`
	Version     string `json:"version"`
	ReleaseName string `json:"releaseName"`
	Namespace   string `json:"namespace"`
	Phase       string `json:"phase"`
	Distributed bool   `json:"distributed,omitempty"`
	Message     string `json:"message,omitempty"`
}

// StackStatus is returned by GET /oapis/console.modelsphere.dev/v1alpha1/stack/status.
type StackStatus struct {
	Namespace      string           `json:"namespace"`
	ChartMuseumURL string           `json:"chartMuseumURL,omitempty"`
	Charts         []string         `json:"charts,omitempty"`
	Releases       []ReleaseSummary `json:"releases"`
	Plugins        []PluginSummary  `json:"plugins"`
	Job            *JobStatus       `json:"job,omitempty"`
}

// UploadResult is returned by POST /oapis/console.modelsphere.dev/v1alpha1/plugins/upload.
type UploadResult struct {
	ChartMuseumURL string   `json:"chartMuseumURL"`
	PluginID       string   `json:"pluginId,omitempty"`
	ChartName      string   `json:"chartName,omitempty"`
	Version        string   `json:"version,omitempty"`
	Warnings       []string `json:"warnings,omitempty"`
}

// PluginInstallRequest installs a single plugin (commercial or open-source) inside the cluster.
type PluginInstallRequest struct {
	// Either ArchiveBase64 (raw .tgz) OR Chart (+ Version) from in-cluster ChartMuseum.
	ArchiveBase64   string         `json:"archiveBase64,omitempty"`
	Chart           string         `json:"chart,omitempty"`
	Version         string         `json:"version,omitempty"`
	Repository      string         `json:"repository,omitempty"`
	ReleaseName     string         `json:"releaseName,omitempty"`
	Namespace       string         `json:"namespace,omitempty"`
	Values          map[string]any `json:"values,omitempty"`
	Register        bool           `json:"register,omitempty"`
	SkipCompatCheck bool           `json:"skipCompatCheck,omitempty"`
}

// PluginInstallResult is returned by POST /oapis/console.modelsphere.dev/v1alpha1/plugins/install.
type PluginInstallResult struct {
	PluginID    string   `json:"pluginId,omitempty"`
	ReleaseName string   `json:"releaseName"`
	Namespace   string   `json:"namespace"`
	Version     string   `json:"version,omitempty"`
	Registered  bool     `json:"registered"`
	Warnings    []string `json:"warnings,omitempty"`
}

// New creates an in-cluster stack & plugin lifecycle manager.
func New(kube *cluster.Kube, cfg config.Platform, consoleVersion string, log *slog.Logger) *Manager {
	if cfg.Namespace == "" {
		cfg.Namespace = cluster.PodNamespace()
	}
	if cfg.Namespace == "" {
		cfg.Namespace = stack.DefaultNamespace
	}
	if cfg.ReleaseName == "" {
		cfg.ReleaseName = "console"
	}
	if cfg.InferenceNamespace == "" {
		cfg.InferenceNamespace = stack.DefaultInferenceNamespace
	}
	if cfg.HelmPath == "" {
		cfg.HelmPath = "helm"
	}
	httpClient := &http.Client{Timeout: 30 * time.Second}
	if cfg.ChartMuseumURL != "" && (cfg.ChartMuseumUsername != "" || cfg.ChartMuseumPassword != "") {
		if target, err := url.Parse(strings.TrimRight(cfg.ChartMuseumURL, "/")); err == nil && target.Scheme != "" && target.Host != "" {
			httpClient.Transport = &chartMuseumAuthTransport{
				base:     http.DefaultTransport,
				target:   target,
				username: cfg.ChartMuseumUsername,
				password: cfg.ChartMuseumPassword,
			}
		}
	}
	return &Manager{
		kube:           kube,
		cfg:            cfg,
		consoleVersion: consoleVersion,
		log:            log,
		httpClient:     httpClient,
	}
}

type chartMuseumAuthTransport struct {
	base     http.RoundTripper
	target   *url.URL
	username string
	password string
}

func (t *chartMuseumAuthTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	base := t.base
	if base == nil {
		base = http.DefaultTransport
	}
	if sameChartMuseumURL(req.URL, t.target) && req.Header.Get("Authorization") == "" {
		clone := req.Clone(req.Context())
		clone.SetBasicAuth(t.username, t.password)
		return base.RoundTrip(clone)
	}
	return base.RoundTrip(req)
}

func sameChartMuseumURL(reqURL, target *url.URL) bool {
	if reqURL == nil || target == nil {
		return false
	}
	if !strings.EqualFold(reqURL.Scheme, target.Scheme) || !strings.EqualFold(reqURL.Host, target.Host) {
		return false
	}
	basePath := strings.TrimRight(target.Path, "/")
	if basePath == "" {
		return true
	}
	return reqURL.Path == basePath || strings.HasPrefix(reqURL.Path, basePath+"/")
}

func (m *Manager) helmRepoAuthArgs(repo string) []string {
	if repo == "" || m.cfg.ChartMuseumURL == "" || (m.cfg.ChartMuseumUsername == "" && m.cfg.ChartMuseumPassword == "") {
		return nil
	}
	reqURL, err1 := url.Parse(strings.TrimRight(repo, "/"))
	targetURL, err2 := url.Parse(strings.TrimRight(m.cfg.ChartMuseumURL, "/"))
	if err1 != nil || err2 != nil || !sameChartMuseumURL(reqURL, targetURL) {
		return nil
	}
	return []string{"--username", m.cfg.ChartMuseumUsername, "--password", m.cfg.ChartMuseumPassword}
}

const jobStaleAfter = 2 * time.Minute

// StartInstall begins an asynchronous full open-source stack installation inside the cluster.
// Execution and state are coordinated across Console replicas via a shared ConfigMap using
// optimistic concurrency (resourceVersion CAS).
func (m *Manager) StartInstall(req InstallRequest) (JobStatus, bool, error) {
	ctx := context.Background()

	var (
		bom *stack.BOM
		err error
	)
	if strings.TrimSpace(req.BOMYAML) != "" {
		bom, err = stack.ParseBOM([]byte(req.BOMYAML))
	} else {
		bom, err = stack.LoadDefaultBOM()
	}
	if err != nil {
		return JobStatus{}, false, err
	}

	var versions map[string]string
	if strings.TrimSpace(req.VersionsYAML) != "" {
		versions, err = stack.ParseVersionsYAML([]byte(req.VersionsYAML))
		if err != nil {
			return JobStatus{}, false, err
		}
	}

	env := m.detectClusterEnv(ctx)
	infNS := req.InferenceNamespace
	if infNS == "" {
		infNS = m.cfg.InferenceNamespace
	}
	chartRepo := strings.TrimSpace(req.ChartRepo)
	if chartRepo == "" && req.Site != nil {
		chartRepo = strings.TrimSpace(req.Site.Spec.ChartRepo)
	}
	planOpts := stack.PlanOptions{
		Mirror:             req.Mirror,
		ChartRepo:          chartRepo,
		Registry:           req.Registry,
		Namespace:          m.cfg.Namespace,
		InferenceNamespace: infNS,
		Versions:           versions,
		Cluster:            env,
		Site:               req.Site,
	}

	// Determine whether any selected component still lacks an explicit version
	// (for example, default BOM without versions or partial --versions overrides).
	probeOpts := planOpts
	probeOpts.DeferVersionResolution = true
	probePlan, err := stack.ResolvePlan(bom, probeOpts)
	if err != nil {
		return JobStatus{}, false, err
	}
	missingVersions := false
	for _, s := range probePlan.Steps {
		if strings.TrimSpace(s.Version) == "" {
			missingVersions = true
			break
		}
	}

	hasSeedImage := req.Site != nil && strings.TrimSpace(req.Site.Spec.SeedImage) != ""
	if chartRepo == "" && m.cfg.ChartMuseumURL != "" && (missingVersions || hasSeedImage) {
		chartRepo = m.cfg.ChartMuseumURL
		planOpts.ChartRepo = chartRepo
	}

	// Defer version resolution into runInstallJob when any selected component
	// still needs discovery from an HTTP chart repository / ChartMuseum.
	deferDiscovery := missingVersions && chartRepo != "" && !strings.HasPrefix(chartRepo, "oci://")
	if deferDiscovery {
		planOpts.DeferVersionResolution = true
	}
	plan, err := stack.ResolvePlan(bom, planOpts)
	if err != nil {
		return JobStatus{}, false, err
	}

	// Console itself is already running; filter it out so only L2 stack components execute.
	l2Steps, stepStatuses := splitL2Steps(plan.Steps)
	plan.Steps = l2Steps

	now := time.Now().UTC()
	candidate := JobStatus{
		ID:         fmt.Sprintf("install-%d", now.UnixNano()),
		BOMVersion: plan.BOMVersion,
		Namespace:  plan.Namespace,
		Phase:      "running",
		OwnerPod:   strings.TrimSpace(os.Getenv("POD_NAME")),
		StartedAt:  now,
		UpdatedAt:  now,
		Steps:      stepStatuses,
	}

	claimed, started, err := m.claimInstallJob(ctx, candidate)
	if err != nil {
		return JobStatus{}, false, err
	}
	if !started {
		return claimed, false, nil
	}

	go m.runInstallJob(bom, planOpts, plan, chartRepo, deferDiscovery)
	return claimed, true, nil
}

func splitL2Steps(steps []stack.InstallStep) ([]stack.InstallStep, []StepStatus) {
	var l2Steps []stack.InstallStep
	var stepStatuses []StepStatus
	for _, s := range steps {
		if s.Component.Name == "console" {
			continue
		}
		l2Steps = append(l2Steps, s)
		stepStatuses = append(stepStatuses, StepStatus{
			Component: s.Component.Name,
			Chart:     s.Component.Chart,
			Version:   s.Version,
			Namespace: s.Namespace,
			Phase:     "pending",
		})
	}
	return l2Steps, stepStatuses
}

func (m *Manager) runInstallJob(bom *stack.BOM, planOpts stack.PlanOptions, plan *stack.InstallPlan, chartRepo string, deferDiscovery bool) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Minute)
	defer cancel()

	// Periodically refresh UpdatedAt so other replicas know this install is still alive.
	hbStop := make(chan struct{})
	go func() {
		ticker := time.NewTicker(20 * time.Second)
		defer ticker.Stop()
		for {
			select {
			case <-hbStop:
				return
			case <-ctx.Done():
				return
			case <-ticker.C:
				m.touchJob(ctx)
			}
		}
	}()

	finish := func(phase, errMsg string) {
		close(hbStop)
		m.mu.Lock()
		if m.job != nil {
			now := time.Now().UTC()
			m.job.Phase = phase
			m.job.Error = errMsg
			m.job.UpdatedAt = now
			m.job.FinishedAt = &now
			snap := cloneJob(*m.job)
			m.mu.Unlock()
			m.persistJob(context.Background(), snap)
			return
		}
		m.mu.Unlock()
	}

	if plan.InferenceNamespace != "" {
		if err := m.ensureNamespace(ctx, plan.InferenceNamespace); err != nil {
			finish("failed", fmt.Sprintf("ensure namespace %s: %v", plan.InferenceNamespace, err))
			return
		}
	}

	// Wait for built-in ChartMuseum to finish seeding charts if using in-cluster repo.
	if chartRepo != "" && chartRepo == m.cfg.ChartMuseumURL {
		if err := m.waitForChartMuseum(ctx, chartRepo, 60*time.Second); err != nil {
			finish("failed", err.Error())
			return
		}
	}

	if deferDiscovery {
		discovered, err := stack.FetchRepoChartVersions(ctx, chartRepo, m.httpClient)
		if err != nil {
			finish("failed", fmt.Sprintf("discover chart versions from %s: %v", chartRepo, err))
			return
		}
		planOpts.ChartVersions = discovered
		planOpts.DeferVersionResolution = false
		resolved, err := stack.ResolvePlan(bom, planOpts)
		if err != nil {
			finish("failed", err.Error())
			return
		}
		l2Steps, stepStatuses := splitL2Steps(resolved.Steps)
		resolved.Steps = l2Steps
		plan = resolved
		m.mu.Lock()
		if m.job != nil {
			m.job.Steps = stepStatuses
			m.job.UpdatedAt = time.Now().UTC()
			snap := cloneJob(*m.job)
			m.mu.Unlock()
			m.persistJob(ctx, snap)
		} else {
			m.mu.Unlock()
		}
	}

	for idx, step := range plan.Steps {
		m.setStepStatus(idx, "installing", "")
		stepVals := step.Values
		if step.Component.Name == "llmscaleoperator" && m.hasUnmanagedCRD(ctx, "llmscalers.autoscaling.modelsphere.dev", step.ReleaseName, step.Namespace) {
			stepVals = copyMap(stepVals)
			stepVals["crd"] = map[string]any{"enabled": false}
		}

		repo := step.Repository
		chartRef := step.ChartRef
		if chartRepo != "" && !strings.HasPrefix(chartRepo, "oci://") {
			repo = strings.TrimRight(chartRepo, "/")
			chartRef = step.Component.Chart
		}

		if err := m.helmUpgradeInstall(ctx, step.ReleaseName, chartRef, repo, step.Version, step.Namespace, stepVals, 5*time.Minute); err != nil {
			m.setStepStatus(idx, "failed", err.Error())
			finish("failed", fmt.Sprintf("install %s: %v", step.Component.Name, err))
			return
		}

		if step.Component.Name == "swiss" {
			swissChartRepo := strings.TrimSpace(chartRepo)
			if swissChartRepo == "" {
				swissChartRepo = strings.TrimSpace(step.Repository)
			}
			if err := m.ensureDefaultSwissProfile(ctx, step.Namespace, plan.InferenceNamespace, swissChartRepo); err != nil {
				m.setStepStatus(idx, "failed", err.Error())
				finish("failed", fmt.Sprintf("initialize swissd-profile: %v", err))
				return
			}
			if err := m.syncSwissReverseProxyAuth(ctx, step.Namespace); err != nil {
				m.log.Warn("sync swiss ReverseProxy auth header", "error", err)
			}
		}

		if step.PluginCR != nil && !step.SelfRegisters {
			cr := step.PluginCR.DeepCopy()
			if m.cfg.ChartMuseumURL != "" {
				cr.Spec.Chart.Repository = m.cfg.ChartMuseumURL
			}
			if err := m.applyPluginCR(ctx, cr); err != nil {
				m.setStepStatus(idx, "failed", err.Error())
				finish("failed", fmt.Sprintf("register Plugin CR %s: %v", cr.Name, err))
				return
			}
		}
		m.setStepStatus(idx, "succeeded", "")
	}

	// Give pluginregistry a moment to reconcile newly installed Plugin CRs.
	m.waitForPluginsInstalled(ctx, 45*time.Second)
	finish("succeeded", "")
}

// Status returns current releases, Plugin CRs, ChartMuseum catalog, and install job snapshot.
func (m *Manager) Status(ctx context.Context) (StackStatus, error) {
	status := StackStatus{
		Namespace:      m.cfg.Namespace,
		ChartMuseumURL: m.cfg.ChartMuseumURL,
		Releases:       []ReleaseSummary{},
		Plugins:        []PluginSummary{},
	}

	if rels, err := m.listReleases(ctx, m.cfg.Namespace); err == nil {
		status.Releases = rels
	}
	if plugins, err := m.listPlugins(ctx); err == nil {
		status.Plugins = plugins
	}
	if m.cfg.ChartMuseumURL != "" {
		if charts, err := m.listChartMuseumCharts(ctx, m.cfg.ChartMuseumURL); err == nil {
			status.Charts = charts
		}
	}

	if job, ok := m.loadPersistedJob(ctx); ok {
		status.Job = &job
	} else {
		m.mu.Lock()
		if m.job != nil {
			snap := cloneJob(*m.job)
			status.Job = &snap
		}
		m.mu.Unlock()
	}
	return status, nil
}

// UploadChart validates (when plugin.yaml is present) and uploads a .tgz chart into in-cluster ChartMuseum.
func (m *Manager) UploadChart(ctx context.Context, data []byte, force bool) (UploadResult, error) {
	if m.cfg.ChartMuseumURL == "" {
		return UploadResult{}, fmt.Errorf("in-cluster ChartMuseum is not configured on Console")
	}
	if len(data) == 0 {
		return UploadResult{}, fmt.Errorf("empty chart archive")
	}

	res := UploadResult{ChartMuseumURL: m.cfg.ChartMuseumURL}
	if artifact, err := inspectArchiveBytes(data); err == nil {
		id := pluginapi.PluginIdentity{Group: artifact.Manifest.Group, Name: artifact.Manifest.Name}
		res.PluginID = id.String()
		res.ChartName = artifact.Chart.Name
		res.Version = artifact.Manifest.Version
		if artifact.FrontendBytes > pluginpackage.FrontendSizeWarningBytes {
			res.Warnings = append(res.Warnings, fmt.Sprintf("frontend assets are %.1f KiB (recommended <= 512 KiB)", float64(artifact.FrontendBytes)/1024.0))
		}
	}

	endpoint := strings.TrimRight(m.cfg.ChartMuseumURL, "/") + "/api/charts"
	if force {
		endpoint += "?force=true"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return UploadResult{}, err
	}
	req.Header.Set("Content-Type", "application/gzip")
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return UploadResult{}, fmt.Errorf("upload chart to ChartMuseum: %w", err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return UploadResult{}, fmt.Errorf("ChartMuseum rejected upload (%d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return res, nil
}

// InstallPlugin installs or upgrades a plugin release directly inside the cluster via Helm.
// Both archive uploads and repository installs are inspected through pluginpackage.Inspect so
// compatibility checks, Plugin CR identity, and Chart.yaml version always come from real metadata.
func (m *Manager) InstallPlugin(ctx context.Context, req PluginInstallRequest) (PluginInstallResult, error) {
	ns := req.Namespace
	if ns == "" {
		ns = m.cfg.Namespace
	}

	var (
		raw        []byte
		sourceRepo = m.cfg.ChartMuseumURL
		err        error
	)
	if req.ArchiveBase64 != "" {
		raw, err = base64.StdEncoding.DecodeString(req.ArchiveBase64)
		if err != nil {
			return PluginInstallResult{}, fmt.Errorf("decode plugin archive: %w", err)
		}
	} else {
		if req.Chart == "" {
			return PluginInstallResult{}, fmt.Errorf("either archiveBase64 or chart name is required")
		}
		repo := req.Repository
		if repo == "" {
			repo = m.cfg.ChartMuseumURL
		}
		if repo == "" && !strings.HasPrefix(req.Chart, "oci://") {
			return PluginInstallResult{}, fmt.Errorf("chart repository is required when installing by chart name")
		}
		sourceRepo = repo
		raw, err = m.pullChartArchive(ctx, req.Chart, repo, req.Version)
		if err != nil {
			return PluginInstallResult{}, err
		}
	}

	f, err := os.CreateTemp("", "modelsphere-plugin-*.tgz")
	if err != nil {
		return PluginInstallResult{}, err
	}
	tempArchive := f.Name()
	defer os.Remove(tempArchive)
	if _, err := f.Write(raw); err != nil {
		_ = f.Close()
		return PluginInstallResult{}, err
	}
	if err := f.Close(); err != nil {
		return PluginInstallResult{}, err
	}

	artifact, err := pluginpackage.Inspect(tempArchive)
	if err != nil {
		return PluginInstallResult{}, fmt.Errorf("validate plugin package: %w", err)
	}
	if !req.SkipCompatCheck {
		if err := checkConsoleCompat(artifact.Manifest.Compatibility, m.consoleVersion); err != nil {
			return PluginInstallResult{}, err
		}
	}

	var warnings []string
	if artifact.FrontendBytes > pluginpackage.FrontendSizeWarningBytes {
		warnings = append(warnings, fmt.Sprintf("frontend assets are %.1f KiB (recommended <= 512 KiB)", float64(artifact.FrontendBytes)/1024.0))
	}

	id := pluginapi.PluginIdentity{Group: artifact.Manifest.Group, Name: artifact.Manifest.Name}
	pluginID := id.String()
	releaseName := req.ReleaseName
	if releaseName == "" {
		releaseName = artifact.Manifest.Name
	}

	if err := m.helmUpgradeInstall(ctx, releaseName, tempArchive, "", "", ns, req.Values, 5*time.Minute); err != nil {
		return PluginInstallResult{}, err
	}

	registered := false
	if req.Register {
		resName, err := id.ResourceName()
		if err != nil {
			return PluginInstallResult{}, err
		}
		pluginCR := &pluginapi.Plugin{
			TypeMeta:   metav1.TypeMeta{APIVersion: pluginapi.GroupVersion.String(), Kind: "Plugin"},
			ObjectMeta: metav1.ObjectMeta{Name: resName},
			Spec: pluginapi.PluginSpec{
				Type:    pluginapi.PluginTypeHelm,
				Scope:   "platform",
				Enabled: true,
				Version: artifact.Chart.Version,
				Chart: pluginapi.ChartConfig{
					Name:        artifact.Chart.Name,
					Namespace:   ns,
					ReleaseName: releaseName,
					Repository:  sourceRepo,
				},
			},
		}
		// Keep Helm-owned registrations untouched; create or refresh Console/CLI-managed registrations.
		helmOwned := false
		if existing, getErr := m.kube.Dynamic().Resource(pluginGVR).Get(ctx, pluginCR.Name, metav1.GetOptions{}); getErr == nil {
			if existing.GetLabels()["app.kubernetes.io/managed-by"] == "Helm" {
				helmOwned = true
				registered = true
			}
		}
		if !helmOwned {
			if err := m.applyPluginCR(ctx, pluginCR); err != nil {
				return PluginInstallResult{}, fmt.Errorf("register Plugin CR %s: %w", pluginCR.Name, err)
			}
			registered = true
		}
	}

	return PluginInstallResult{
		PluginID:    pluginID,
		ReleaseName: releaseName,
		Namespace:   ns,
		Version:     artifact.Chart.Version,
		Registered:  registered,
		Warnings:    warnings,
	}, nil
}

func (m *Manager) pullChartArchive(ctx context.Context, chartRef, repo, version string) ([]byte, error) {
	tmpDir, err := os.MkdirTemp("", "modelsphere-helm-pull-*")
	if err != nil {
		return nil, err
	}
	defer os.RemoveAll(tmpDir)

	args := []string{"pull", chartRef, "--destination", tmpDir}
	if repo != "" && !strings.HasPrefix(repo, "oci://") && !strings.HasPrefix(chartRef, "oci://") {
		args = append(args, "--repo", strings.TrimRight(repo, "/"))
		args = append(args, m.helmRepoAuthArgs(repo)...)
	}
	if version != "" {
		args = append(args, "--version", version)
	}
	if _, err := m.runHelm(ctx, tmpDir, args...); err != nil {
		return nil, fmt.Errorf("pull chart %s: %w", chartRef, err)
	}
	matches, err := filepath.Glob(filepath.Join(tmpDir, "*.tgz"))
	if err != nil || len(matches) == 0 {
		return nil, fmt.Errorf("pulled chart archive not found for %s", chartRef)
	}
	return os.ReadFile(matches[0])
}

// UninstallPlugin removes a plugin Helm release and deletes any matching Plugin CR.
func (m *Manager) UninstallPlugin(ctx context.Context, release, namespace string) error {
	if release == "" {
		return fmt.Errorf("release name is required")
	}
	if namespace == "" {
		namespace = m.cfg.Namespace
	}
	if _, err := m.runHelm(ctx, "", "uninstall", release, "--namespace", namespace, "--wait", "--timeout", "5m"); err != nil {
		return err
	}
	if list, err := m.kube.Dynamic().Resource(pluginGVR).List(ctx, metav1.ListOptions{}); err == nil {
		for _, item := range list.Items {
			relName, _, _ := unstructured.NestedString(item.Object, "spec", "chart", "releaseName")
			relNS, _, _ := unstructured.NestedString(item.Object, "spec", "chart", "namespace")
			if relName == release && (relNS == "" || relNS == namespace) {
				_ = m.kube.Dynamic().Resource(pluginGVR).Delete(ctx, item.GetName(), metav1.DeleteOptions{})
			}
		}
	}
	return nil
}

func (m *Manager) helmUpgradeInstall(ctx context.Context, release, chartRef, repo, version, namespace string, values map[string]any, timeout time.Duration) error {
	args := []string{"upgrade", "--install", release, chartRef, "--namespace", namespace, "--create-namespace", "--wait", "--atomic", "--timeout", timeout.String()}
	isolatedDir := ""
	if repo != "" && !strings.HasPrefix(repo, "oci://") {
		args = append(args, "--repo", repo)
		args = append(args, m.helmRepoAuthArgs(repo)...)
		tmpDir, err := os.MkdirTemp("", "modelsphere-helm-work-*")
		if err != nil {
			return err
		}
		defer os.RemoveAll(tmpDir)
		isolatedDir = tmpDir
	}
	if version != "" && !strings.HasSuffix(chartRef, ".tgz") {
		args = append(args, "--version", version)
	}
	if len(values) > 0 {
		raw, err := yaml.Marshal(values)
		if err != nil {
			return fmt.Errorf("encode helm values for %s: %w", release, err)
		}
		vf, err := os.CreateTemp("", "modelsphere-values-*.yaml")
		if err != nil {
			return err
		}
		valPath := vf.Name()
		defer os.Remove(valPath)
		if _, err := vf.Write(raw); err != nil {
			_ = vf.Close()
			return err
		}
		_ = vf.Close()
		args = append(args, "-f", valPath)
	}
	_, err := m.runHelm(ctx, isolatedDir, args...)
	return err
}

func (m *Manager) runHelm(ctx context.Context, dir string, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, m.cfg.HelmPath, args...)
	if dir != "" {
		cmd.Dir = dir
	}
	cmd.Env = append(os.Environ(),
		"HELM_CACHE_HOME=/tmp/helm/cache",
		"HELM_CONFIG_HOME=/tmp/helm/config",
		"HELM_DATA_HOME=/tmp/helm/data",
	)
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		detail := strings.TrimSpace(stderr.String() + " " + stdout.String())
		if len(detail) > 2048 {
			detail = detail[:2048] + "..."
		}
		return nil, fmt.Errorf("helm %s: %w: %s", strings.Join(args[:min(2, len(args))], " "), err, detail)
	}
	return stdout.Bytes(), nil
}

func (m *Manager) listReleases(ctx context.Context, namespace string) ([]ReleaseSummary, error) {
	out, err := m.runHelm(ctx, "", "list", "--namespace", namespace, "-o", "json")
	if err != nil {
		return nil, err
	}
	var rels []ReleaseSummary
	if err := json.Unmarshal(out, &rels); err != nil {
		return nil, err
	}
	return rels, nil
}

func (m *Manager) listPlugins(ctx context.Context) ([]PluginSummary, error) {
	list, err := m.kube.Dynamic().Resource(pluginGVR).List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, err
	}
	out := make([]PluginSummary, 0, len(list.Items))
	for _, item := range list.Items {
		ver, _, _ := unstructured.NestedString(item.Object, "spec", "version")
		relName, _, _ := unstructured.NestedString(item.Object, "spec", "chart", "releaseName")
		relNS, _, _ := unstructured.NestedString(item.Object, "spec", "chart", "namespace")
		phase, _, _ := unstructured.NestedString(item.Object, "status", "phase")
		msg, _, _ := unstructured.NestedString(item.Object, "status", "message")
		dist, _, _ := unstructured.NestedBool(item.Object, "status", "frontendStatus", "distributed")
		out = append(out, PluginSummary{
			Name:        item.GetName(),
			Version:     ver,
			ReleaseName: relName,
			Namespace:   relNS,
			Phase:       phase,
			Distributed: dist,
			Message:     msg,
		})
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func (m *Manager) listChartMuseumCharts(ctx context.Context, baseURL string) ([]string, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/api/charts", nil)
	if err != nil {
		return nil, err
	}
	resp, err := m.httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("chartmuseum status %d", resp.StatusCode)
	}
	var catalog map[string]any
	if err := json.NewDecoder(resp.Body).Decode(&catalog); err != nil {
		return nil, err
	}
	names := make([]string, 0, len(catalog))
	for k := range catalog {
		names = append(names, k)
	}
	sort.Strings(names)
	return names, nil
}

func (m *Manager) waitForChartMuseum(ctx context.Context, baseURL string, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		if charts, err := m.listChartMuseumCharts(ctx, baseURL); err == nil && len(charts) > 0 {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(1 * time.Second):
		}
	}
	return fmt.Errorf("timed out waiting for in-cluster ChartMuseum (%s) to serve seeded charts", baseURL)
}

func (m *Manager) detectClusterEnv(ctx context.Context) stack.ClusterEnv {
	env := stack.ClusterEnv{Detected: true}
	if m.kube == nil || m.kube.Typed() == nil {
		return env
	}
	if nodes, err := m.kube.Typed().CoreV1().Nodes().List(ctx, metav1.ListOptions{}); err == nil {
		env.SingleNode = len(nodes.Items) <= 1
	}
	if scs, err := m.kube.Typed().StorageV1().StorageClasses().List(ctx, metav1.ListOptions{}); err == nil {
		env.HasStorageClass = len(scs.Items) > 0
	}
	return env
}

func (m *Manager) ensureNamespace(ctx context.Context, name string) error {
	_, err := m.kube.Typed().CoreV1().Namespaces().Get(ctx, name, metav1.GetOptions{})
	if err == nil {
		return nil
	}
	if !apierrors.IsNotFound(err) {
		return err
	}
	_, err = m.kube.Typed().CoreV1().Namespaces().Create(ctx, &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{Name: name},
	}, metav1.CreateOptions{})
	if err != nil && !apierrors.IsAlreadyExists(err) {
		return err
	}
	return nil
}

const defaultSwissChartRepo = "https://modelsphere.github.io/helm-charts"

func (m *Manager) ensureDefaultSwissProfile(ctx context.Context, namespace, inferenceNS, chartRepo string) error {
	const cmName = "swissd-profile"
	_, err := m.kube.Typed().CoreV1().ConfigMaps(namespace).Get(ctx, cmName, metav1.GetOptions{})
	if err == nil {
		return nil
	}
	if !apierrors.IsNotFound(err) {
		return err
	}
	clusterName := "modelsphere"
	if nodes, err := m.kube.Typed().CoreV1().Nodes().List(ctx, metav1.ListOptions{}); err == nil && len(nodes.Items) > 0 {
		clusterName = nodes.Items[0].Name
	}
	chartRepo = strings.TrimSpace(chartRepo)
	if chartRepo == "" {
		chartRepo = defaultSwissChartRepo
	}
	if strings.HasPrefix(chartRepo, "oci://") {
		chartRepo = strings.TrimRight(chartRepo, "/")
	} else if !strings.HasSuffix(chartRepo, "/") {
		chartRepo += "/"
	}
	profileYAML := fmt.Sprintf(`name: %s
namespace: %s
chartRepo: %s
model:
  pathTemplate: /data/model/{{name}}
cache:
  enabled: false
scaler:
  serverAddress: http://decision-gen.%s.svc:80
  sloAddress: http://slo-api.%s.svc:80
  sloTokenSecret: %s/slo-api
  sloTokenKey: token
route:
  enabled: true
  nginxService: %s/openresty
  nginxConfigMap: %s/openresty-conf
nodes:
  gpusPerNode: 1
  gpus:
    - resource: nvidia.com/gpu
      vendor: nvidia
      labelKey: nvidia.com/gpu.product
`, clusterName, inferenceNS, chartRepo, namespace, namespace, namespace, namespace, namespace)
	_, err = m.kube.Typed().CoreV1().ConfigMaps(namespace).Create(ctx, &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: cmName, Namespace: namespace},
		Data:       map[string]string{"profile.yaml": profileYAML},
	}, metav1.CreateOptions{})
	if err != nil && !apierrors.IsAlreadyExists(err) {
		return err
	}
	return nil
}

// syncSwissReverseProxyAuth reads Secret/swissd-auth (proxyKey) and patches Console's
// ReverseProxy CR directly so no second `helm upgrade console` is ever required.
func (m *Manager) syncSwissReverseProxyAuth(ctx context.Context, namespace string) error {
	sec, err := m.kube.Typed().CoreV1().Secrets(namespace).Get(ctx, "swissd-auth", metav1.GetOptions{})
	if err != nil {
		return err
	}
	proxyKey := strings.TrimSpace(string(sec.Data["proxyKey"]))
	if proxyKey == "" {
		return nil
	}

	rps, err := m.kube.Dynamic().Resource(reverseProxyGVR).Namespace(namespace).List(ctx, metav1.ListOptions{
		LabelSelector: "modelsphere.dev/backend=swiss",
	})
	if err != nil {
		return err
	}
	patchBytes, err := json.Marshal(map[string]any{
		"spec": map[string]any{
			"directives": map[string]any{
				"headerUp": []string{"Authorization Bearer " + proxyKey},
			},
		},
	})
	if err != nil {
		return err
	}
	for _, rp := range rps.Items {
		if _, err := m.kube.Dynamic().Resource(reverseProxyGVR).Namespace(namespace).Patch(
			ctx, rp.GetName(), types.MergePatchType, patchBytes, metav1.PatchOptions{},
		); err != nil {
			return err
		}
	}
	return nil
}

func (m *Manager) hasUnmanagedCRD(ctx context.Context, crdName, releaseName, namespace string) bool {
	obj, err := m.kube.Dynamic().Resource(crdGVR).Get(ctx, crdName, metav1.GetOptions{})
	if err != nil {
		return false
	}
	labels := obj.GetLabels()
	anns := obj.GetAnnotations()
	return labels["app.kubernetes.io/managed-by"] != "Helm" ||
		anns["meta.helm.sh/release-name"] != releaseName ||
		anns["meta.helm.sh/release-namespace"] != namespace
}

func (m *Manager) applyPluginCR(ctx context.Context, cr *pluginapi.Plugin) error {
	raw, err := sigyaml.Marshal(cr)
	if err != nil {
		return err
	}
	var obj unstructured.Unstructured
	if err := sigyaml.Unmarshal(raw, &obj.Object); err != nil {
		return err
	}
	res := m.kube.Dynamic().Resource(pluginGVR)
	existing, err := res.Get(ctx, cr.Name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		_, err = res.Create(ctx, &obj, metav1.CreateOptions{})
		return err
	}
	if err != nil {
		return err
	}
	obj.SetResourceVersion(existing.GetResourceVersion())
	_, err = res.Update(ctx, &obj, metav1.UpdateOptions{})
	return err
}

func (m *Manager) waitForPluginsInstalled(ctx context.Context, timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		plugins, err := m.listPlugins(ctx)
		if err == nil && len(plugins) > 0 {
			ready := true
			for _, p := range plugins {
				if !strings.EqualFold(p.Phase, "Installed") {
					ready = false
					break
				}
			}
			if ready {
				return
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(2 * time.Second):
		}
	}
}

func (m *Manager) setStepStatus(idx int, phase, msg string) {
	m.mu.Lock()
	var snap *JobStatus
	if m.job != nil && idx >= 0 && idx < len(m.job.Steps) {
		m.job.Steps[idx].Phase = phase
		m.job.Steps[idx].Message = msg
		m.job.UpdatedAt = time.Now().UTC()
		cp := cloneJob(*m.job)
		snap = &cp
	}
	m.mu.Unlock()
	if snap != nil {
		m.persistJob(context.Background(), *snap)
	}
}

func (m *Manager) touchJob(ctx context.Context) {
	m.mu.Lock()
	var snap *JobStatus
	if m.job != nil && m.job.Phase == "running" {
		m.job.UpdatedAt = time.Now().UTC()
		cp := cloneJob(*m.job)
		snap = &cp
	}
	m.mu.Unlock()
	if snap != nil {
		m.persistJob(ctx, *snap)
	}
}

func (m *Manager) jobConfigMapName() string {
	return m.cfg.ReleaseName + "-stack-install-state"
}

func (m *Manager) loadPersistedJob(ctx context.Context) (JobStatus, bool) {
	if m.kube == nil || m.kube.Typed() == nil {
		return JobStatus{}, false
	}
	cm, err := m.kube.Typed().CoreV1().ConfigMaps(m.cfg.Namespace).Get(ctx, m.jobConfigMapName(), metav1.GetOptions{})
	if err != nil {
		return JobStatus{}, false
	}
	raw := cm.Data["job.json"]
	if raw == "" {
		return JobStatus{}, false
	}
	var job JobStatus
	if err := json.Unmarshal([]byte(raw), &job); err != nil {
		return JobStatus{}, false
	}
	return job, true
}

func (m *Manager) claimInstallJob(ctx context.Context, candidate JobStatus) (JobStatus, bool, error) {
	m.mu.Lock()
	if m.job != nil && m.job.Phase == "running" && time.Since(m.job.UpdatedAt) < jobStaleAfter {
		snap := cloneJob(*m.job)
		m.mu.Unlock()
		return snap, false, nil
	}
	m.mu.Unlock()

	if m.kube == nil || m.kube.Typed() == nil {
		m.mu.Lock()
		cp := cloneJob(candidate)
		m.job = &cp
		m.mu.Unlock()
		return candidate, true, nil
	}

	cmClient := m.kube.Typed().CoreV1().ConfigMaps(m.cfg.Namespace)
	cmName := m.jobConfigMapName()
	raw, err := json.Marshal(candidate)
	if err != nil {
		return JobStatus{}, false, err
	}

	existing, err := cmClient.Get(ctx, cmName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		_, createErr := cmClient.Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{Name: cmName, Namespace: m.cfg.Namespace},
			Data:       map[string]string{"job.json": string(raw)},
		}, metav1.CreateOptions{})
		if createErr == nil {
			m.mu.Lock()
			cp := cloneJob(candidate)
			m.job = &cp
			m.mu.Unlock()
			return candidate, true, nil
		}
		if !apierrors.IsAlreadyExists(createErr) {
			return JobStatus{}, false, fmt.Errorf("persist install job state: %w", createErr)
		}
		if winner, ok := m.loadPersistedJob(ctx); ok {
			return winner, false, nil
		}
		return JobStatus{}, false, createErr
	}
	if err != nil {
		return JobStatus{}, false, fmt.Errorf("read install job state: %w", err)
	}

	var cur JobStatus
	if json.Unmarshal([]byte(existing.Data["job.json"]), &cur) == nil {
		if cur.Phase == "running" && time.Since(cur.UpdatedAt) < jobStaleAfter {
			return cur, false, nil
		}
	}

	updated := existing.DeepCopy()
	if updated.Data == nil {
		updated.Data = map[string]string{}
	}
	updated.Data["job.json"] = string(raw)
	if _, updErr := cmClient.Update(ctx, updated, metav1.UpdateOptions{}); updErr != nil {
		if apierrors.IsConflict(updErr) {
			if winner, ok := m.loadPersistedJob(ctx); ok {
				return winner, false, nil
			}
		}
		return JobStatus{}, false, fmt.Errorf("claim install job state: %w", updErr)
	}

	m.mu.Lock()
	cp := cloneJob(candidate)
	m.job = &cp
	m.mu.Unlock()
	return candidate, true, nil
}

func (m *Manager) persistJob(ctx context.Context, job JobStatus) {
	if m.kube == nil || m.kube.Typed() == nil {
		return
	}
	raw, err := json.Marshal(job)
	if err != nil {
		return
	}
	cmClient := m.kube.Typed().CoreV1().ConfigMaps(m.cfg.Namespace)
	cmName := m.jobConfigMapName()
	cm, err := cmClient.Get(ctx, cmName, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		_, _ = cmClient.Create(ctx, &corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{Name: cmName, Namespace: m.cfg.Namespace},
			Data:       map[string]string{"job.json": string(raw)},
		}, metav1.CreateOptions{})
		return
	}
	if err != nil {
		return
	}
	updated := cm.DeepCopy()
	if updated.Data == nil {
		updated.Data = map[string]string{}
	}
	updated.Data["job.json"] = string(raw)
	_, _ = cmClient.Update(ctx, updated, metav1.UpdateOptions{})
}

func cloneJob(j JobStatus) JobStatus {
	cp := j
	cp.Steps = append([]StepStatus(nil), j.Steps...)
	if j.FinishedAt != nil {
		t := *j.FinishedAt
		cp.FinishedAt = &t
	}
	return cp
}

func copyMap(in map[string]any) map[string]any {
	out := make(map[string]any, len(in)+1)
	for k, v := range in {
		out[k] = v
	}
	return out
}

func inspectArchiveBytes(data []byte) (pluginpackage.Artifact, error) {
	f, err := os.CreateTemp("", "modelsphere-inspect-*.tgz")
	if err != nil {
		return pluginpackage.Artifact{}, err
	}
	name := f.Name()
	defer os.Remove(name)
	if _, err := f.Write(data); err != nil {
		_ = f.Close()
		return pluginpackage.Artifact{}, err
	}
	if err := f.Close(); err != nil {
		return pluginpackage.Artifact{}, err
	}
	return pluginpackage.Inspect(name)
}

func checkConsoleCompat(compat *pluginpackage.Compatibility, consoleVersion string) error {
	if compat == nil || strings.TrimSpace(compat.ConsoleVersion) == "" || strings.TrimSpace(consoleVersion) == "" {
		return nil
	}
	v, err := semver.NewVersion(strings.TrimPrefix(strings.TrimSpace(consoleVersion), "v"))
	if err != nil {
		return nil
	}
	c, err := semver.NewConstraint(compat.ConsoleVersion)
	if err != nil {
		return fmt.Errorf("invalid compatibility.consoleVersion constraint %q: %w", compat.ConsoleVersion, err)
	}
	if !c.Check(v) {
		return fmt.Errorf("plugin requires console %s, but running console is %s", compat.ConsoleVersion, consoleVersion)
	}
	return nil
}
