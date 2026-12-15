package plugincli

import (
	"context"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	helmassets "github.com/modelsphere/console/helm"
	"github.com/modelsphere/console/internal/stack"
	"github.com/modelsphere/console/internal/stackops"
	"github.com/spf13/cobra"
	"gopkg.in/yaml.v3"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

func checkCommand(options *Options) *cobra.Command {
	return &cobra.Command{
		Use:   "check",
		Short: "Check cluster environment before installing ModelSphere",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			runner, err := options.runner()
			if err != nil {
				return err
			}
			cfg, err := runner.clientConfig()
			if err != nil {
				return err
			}
			client, err := kubernetes.NewForConfig(cfg)
			if err != nil {
				return fmt.Errorf("create Kubernetes client: %w", err)
			}
			return runEnvironmentCheck(cmd.Context(), client, runner, cmd.OutOrStdout())
		},
	}
}

func runEnvironmentCheck(ctx context.Context, client kubernetes.Interface, runner Runner, out io.Writer) error {
	helmVer := ""
	if outBytes, err := runner.helm(ctx, "version", "--short"); err == nil {
		helmVer = strings.TrimSpace(string(outBytes))
	}
	report, err := stack.RunPreflight(ctx, client, helmVer)
	if err != nil {
		return err
	}
	if err := report.WriteTable(out); err != nil {
		return err
	}
	if report.HasFailures() {
		return fmt.Errorf("environment check failed")
	}
	return nil
}

type stackInstallFlags struct {
	mirror            string
	chartRepo         string
	registry          string
	seedImage         string
	offlineDir        string
	namespace         string
	siteFile          string
	bomFile           string
	versionsFile      string
	nodePort          int
	skipCheck         bool
	skipPasswordReset bool
	dryRun            bool
	wait              bool
}

func (f *stackInstallFlags) bind(cmd *cobra.Command, withApplyFlags bool) {
	cmd.Flags().StringVar(&f.mirror, "mirror", "", "Mirror preset from BOM: global or cn (auto-enabled by CNZONE=cn)")
	cmd.Flags().StringVar(&f.chartRepo, "chart-repo", "", "Unified ChartMuseum / Helm chart repository URL for all BOM charts")
	cmd.Flags().StringVar(&f.registry, "registry", "", "Override image registry prefix")
	cmd.Flags().StringVar(&f.seedImage, "seed-image", "", "Pre-packaged ChartMuseum seed image carrying ModelSphere charts")
	cmd.Flags().StringVar(&f.offlineDir, "offline", "", "Local air-gapped bundle directory containing charts/*.tgz")
	cmd.Flags().StringVarP(&f.namespace, "namespace", "n", "", "Target namespace (default: modelsphere-system)")
	cmd.Flags().StringVarP(&f.siteFile, "site", "f", "", "External site configuration YAML")
	cmd.Flags().StringVar(&f.bomFile, "bom", "", "Override Release BOM YAML file")
	cmd.Flags().StringVar(&f.versionsFile, "versions", "", "Component versions YAML (compatible with modelsphere environments/default.yaml)")
	if withApplyFlags {
		cmd.Flags().IntVar(&f.nodePort, "node-port", 30370, "Console NodePort (0 lets Kubernetes pick a port)")
		cmd.Flags().BoolVar(&f.skipCheck, "skip-check", false, "Skip automatic cluster environment check before installing")
		cmd.Flags().BoolVar(&f.skipPasswordReset, "skip-password-reset", false, "Skip forced admin password reset on first login (for dev/test clusters)")
		cmd.Flags().BoolVar(&f.dryRun, "dry-run", false, "Resolve and print the install plan without mutating the cluster")
		cmd.Flags().BoolVar(&f.wait, "wait", true, "Wait for installation to complete")
	}
}

func resolveStackPlan(ctx context.Context, f *stackInstallFlags, env stack.ClusterEnv) (*stack.InstallPlan, *stack.SiteConfig, string, error) {
	var (
		bom *stack.BOM
		err error
	)
	if f.bomFile != "" {
		bom, err = stack.LoadBOMFile(f.bomFile)
	} else {
		bom, err = stack.LoadDefaultBOM()
	}
	if err != nil {
		return nil, nil, "", err
	}
	var site *stack.SiteConfig
	if f.siteFile != "" {
		site, err = stack.LoadSiteConfig(f.siteFile)
		if err != nil {
			return nil, nil, "", err
		}
	}
	var versions map[string]string
	if f.versionsFile != "" {
		versions, err = stack.LoadVersionsFile(f.versionsFile)
		if err != nil {
			return nil, nil, "", err
		}
	}
	effectiveOffline := strings.TrimSpace(f.offlineDir)
	effectiveChartRepo := strings.TrimSpace(f.chartRepo)
	if site != nil {
		if effectiveOffline == "" {
			effectiveOffline = strings.TrimSpace(site.Spec.OfflineDir)
		}
		if effectiveChartRepo == "" {
			effectiveChartRepo = strings.TrimSpace(site.Spec.ChartRepo)
		}
	}
	var chartVersions map[string]string
	if effectiveOffline != "" {
		discovered, discErr := stack.DiscoverOfflineVersions(effectiveOffline)
		if discErr != nil {
			return nil, nil, "", discErr
		}
		chartVersions = discovered
	} else if effectiveChartRepo != "" && !strings.HasPrefix(effectiveChartRepo, "oci://") {
		discovered, fetchErr := stack.FetchRepoChartVersions(ctx, effectiveChartRepo, nil)
		if fetchErr != nil {
			return nil, nil, "", fmt.Errorf("discover chart versions from %s: %w", effectiveChartRepo, fetchErr)
		}
		chartVersions = discovered
	}
	env.NodePort = f.nodePort
	env.SkipPasswordReset = f.skipPasswordReset
	mirror := f.mirror
	if mirror == "" && isCNZoneEnv() {
		mirror = "cn"
	}
	plan, err := stack.ResolvePlan(bom, stack.PlanOptions{
		Mirror:        mirror,
		ChartRepo:     f.chartRepo,
		Registry:      f.registry,
		SeedImage:     f.seedImage,
		OfflineDir:    f.offlineDir,
		Namespace:     f.namespace,
		Versions:      versions,
		ChartVersions: chartVersions,
		Cluster:       env,
		Site:          site,
	})
	return plan, site, mirror, err
}

func isCNZoneEnv() bool {
	v := strings.TrimSpace(os.Getenv("CNZONE"))
	if v == "" {
		v = strings.TrimSpace(os.Getenv("cnzone"))
	}
	switch strings.ToLower(v) {
	case "cn", "1", "true", "yes":
		return true
	default:
		return false
	}
}

func stackInstallCommand(options *Options) *cobra.Command {
	flags := &stackInstallFlags{}
	cmd := &cobra.Command{
		Use:   "install",
		Short: "Install or upgrade the full open-source ModelSphere stack",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			if flags.dryRun {
				plan, _, _, err := resolveStackPlan(cmd.Context(), flags, stack.ClusterEnv{})
				if err != nil {
					return err
				}
				return writeInstallPlan(cmd.OutOrStdout(), plan)
			}

			out := cmd.OutOrStdout()
			var (
				nodeIP string
				client kubernetes.Interface
				env    stack.ClusterEnv
			)

			// Step 1: When no remote --console-url is given, bootstrap L1 Console (+ built-in ChartMuseum)
			// from the embedded chart so Console itself can execute all L2 installs inside the cluster.
			if strings.TrimSpace(options.ConsoleURL) == "" {
				runner, err := options.runner()
				if err != nil {
					return err
				}
				cfg, err := runner.clientConfig()
				if err != nil {
					return err
				}
				client, err = kubernetes.NewForConfig(cfg)
				if err != nil {
					return fmt.Errorf("create Kubernetes client: %w", err)
				}
				if !flags.skipCheck {
					if err := runEnvironmentCheck(cmd.Context(), client, runner, out); err != nil {
						return err
					}
					_, _ = fmt.Fprintln(out)
				}
				env, nodeIP = detectClusterEnv(cmd.Context(), client)
			}

			plan, site, mirror, err := resolveStackPlan(cmd.Context(), flags, env)
			if err != nil {
				return err
			}
			if err := writeInstallPlan(out, plan); err != nil {
				return err
			}

			if strings.TrimSpace(options.ConsoleURL) == "" {
				runner, err := options.runner()
				if err != nil {
					return err
				}
				if err := bootstrapConsoleL1(cmd.Context(), out, runner, options, plan); err != nil {
					return err
				}
			}

			// Step 2: Delegate full L2 stack installation to Console's in-cluster management API (no port-forward).
			api, err := newConsoleClient(cmd.Context(), options, plan.Namespace, "console-console")
			if err != nil {
				return err
			}
			if err := api.WaitReady(cmd.Context(), 60*time.Second); err != nil {
				return err
			}

			var bomYAML string
			if flags.bomFile != "" {
				rawBOM, err := os.ReadFile(flags.bomFile)
				if err != nil {
					return fmt.Errorf("read BOM %s: %w", flags.bomFile, err)
				}
				bomYAML = string(rawBOM)
			}
			var versionsYAML string
			if flags.versionsFile != "" {
				rawVersions, err := os.ReadFile(flags.versionsFile)
				if err != nil {
					return fmt.Errorf("read versions file %s: %w", flags.versionsFile, err)
				}
				versionsYAML = string(rawVersions)
			}

			delegateChartRepo := strings.TrimSpace(flags.chartRepo)
			var delegateSite *stack.SiteConfig
			if site != nil {
				copied := *site
				delegateSite = &copied
			}
			if delegateChartRepo == "" && delegateSite != nil {
				delegateChartRepo = strings.TrimSpace(delegateSite.Spec.ChartRepo)
			}
			if plan.OfflineDir != "" {
				// Clear the operator-local offlineDir before delegating to the in-cluster Console pod.
				if delegateSite != nil {
					delegateSite.Spec.OfflineDir = ""
				}
				// Upload local offline L2 charts into Console's built-in ChartMuseum when no external
				// chart repository or seed image is configured so air-gapped installs work end-to-end.
				if delegateChartRepo == "" && plan.SeedImage == "" {
					uploadedRepo, err := uploadOfflineL2Charts(cmd.Context(), out, api, plan)
					if err != nil {
						return err
					}
					delegateChartRepo = uploadedRepo
				}
				// Forward all resolved offline/override versions so StartInstall matches the CLI plan.
				versionsYAML, err = marshalPlanVersionsYAML(plan)
				if err != nil {
					return err
				}
			}
			if delegateChartRepo == "" && plan.SeedImage != "" {
				// Seeded ChartMuseum will hold the charts inside the cluster.
				if delegateSite == nil {
					delegateSite = &stack.SiteConfig{}
				}
				if delegateSite.Spec.SeedImage == "" {
					delegateSite.Spec.SeedImage = plan.SeedImage
				}
			}
			_, _ = fmt.Fprintf(out, "\nDelegating L2 stack installation to Console API (%s)...\n", plan.Namespace)
			job, err := api.StartStackInstall(cmd.Context(), stackops.InstallRequest{
				Mirror:             mirror,
				ChartRepo:          delegateChartRepo,
				Registry:           flags.registry,
				InferenceNamespace: plan.InferenceNamespace,
				BOMYAML:            bomYAML,
				VersionsYAML:       versionsYAML,
				Site:               delegateSite,
			})
			if err != nil {
				return err
			}
			if !flags.wait {
				_, _ = fmt.Fprintf(out, "Install job %s started (%s). Track progress with: modelsphere status -n %s\n", job.ID, job.Phase, plan.Namespace)
				return nil
			}

			if err := waitForStackJob(cmd.Context(), out, api, job); err != nil {
				return err
			}

			consolePort := int32(flags.nodePort)
			if client != nil {
				if p := resolveConsoleNodePort(cmd.Context(), client, plan.Namespace); p > 0 {
					consolePort = p
				}
			}
			_, _ = fmt.Fprintf(out, "\nModelSphere (%s) installed in %s.\n", plan.BOMVersion, plan.Namespace)
			if nodeIP != "" && consolePort > 0 {
				_, _ = fmt.Fprintf(out, "Console URL : http://%s:%d/\n", nodeIP, consolePort)
			}
			_, _ = fmt.Fprintf(out, "Verify state: modelsphere status -n %s\n", plan.Namespace)
			return nil
		},
	}
	flags.bind(cmd, true)
	return cmd
}

func bootstrapConsoleL1(ctx context.Context, out io.Writer, runner Runner, options *Options, plan *stack.InstallPlan) error {
	var consoleStep *stack.InstallStep
	for i := range plan.Steps {
		if plan.Steps[i].Component.Name == "console" {
			consoleStep = &plan.Steps[i]
			break
		}
	}
	if consoleStep == nil {
		return nil
	}

	chartRef := consoleStep.ChartRef
	repo := consoleStep.Repository
	version := consoleStep.Version

	if plan.OfflineDir == "" && plan.ChartRepo == "" && consoleStep.Version == embeddedConsoleChartVersion() {
		extracted, err := extractEmbeddedConsoleChart()
		if err != nil {
			return fmt.Errorf("extract embedded console chart: %w", err)
		}
		defer os.RemoveAll(extracted)
		if _, err := runner.kubectl(ctx, "apply", "-f", filepath.Join(extracted, "crds")); err != nil {
			return fmt.Errorf("apply console CRDs: %w", err)
		}
		chartRef = extracted
		repo = ""
		version = ""
	}

	_, _ = fmt.Fprintf(out, "\n[L1] Bootstrapping Console + built-in ChartMuseum in %s...\n", consoleStep.Namespace)
	var valuesFiles []string
	if len(consoleStep.Values) > 0 {
		data, err := yaml.Marshal(consoleStep.Values)
		if err != nil {
			return fmt.Errorf("encode console values: %w", err)
		}
		tmpPath, err := writeProtectedValues(data)
		if err != nil {
			return err
		}
		defer os.Remove(tmpPath)
		valuesFiles = append(valuesFiles, tmpPath)
	}
	return runner.UpgradeStackChart(ctx, consoleStep.ReleaseName, chartRef, repo, version, consoleStep.Namespace, valuesFiles, true, options.Timeout)
}

func uploadOfflineL2Charts(ctx context.Context, out io.Writer, api *consoleClient, plan *stack.InstallPlan) (string, error) {
	var chartMuseumURL string
	uploaded := 0
	for _, step := range plan.Steps {
		if step.Component.Name == "console" {
			continue
		}
		data, err := os.ReadFile(step.ChartRef)
		if err != nil {
			return "", fmt.Errorf("read offline chart archive %s for %s: %w", step.ChartRef, step.Component.Name, err)
		}
		var res stackops.UploadResult
		if uploaded == 0 {
			deadline := time.Now().Add(30 * time.Second)
			for {
				res, err = api.UploadChart(ctx, data, true)
				if err == nil || time.Now().After(deadline) {
					break
				}
				select {
				case <-ctx.Done():
					return "", ctx.Err()
				case <-time.After(1 * time.Second):
				}
			}
		} else {
			res, err = api.UploadChart(ctx, data, true)
		}
		if err != nil {
			return "", fmt.Errorf("upload offline chart %s (%s) to in-cluster ChartMuseum: %w", step.Component.Name, filepath.Base(step.ChartRef), err)
		}
		uploaded++
		if chartMuseumURL == "" {
			chartMuseumURL = strings.TrimSpace(res.ChartMuseumURL)
		}
	}
	if uploaded > 0 {
		_, _ = fmt.Fprintf(out, "Uploaded %d offline L2 chart archive(s) into in-cluster ChartMuseum (%s).\n", uploaded, chartMuseumURL)
	}
	return chartMuseumURL, nil
}

func marshalPlanVersionsYAML(plan *stack.InstallPlan) (string, error) {
	versions := make(map[string]string, len(plan.Steps))
	for _, step := range plan.Steps {
		if strings.TrimSpace(step.Version) == "" {
			continue
		}
		key := strings.TrimSpace(step.Component.VersionsKey)
		if key == "" {
			key = step.Component.Name
		}
		versions[key] = step.Version
	}
	raw, err := yaml.Marshal(map[string]any{"versions": versions})
	if err != nil {
		return "", fmt.Errorf("encode resolved versions YAML: %w", err)
	}
	return string(raw), nil
}

func waitForStackJob(ctx context.Context, out io.Writer, api *consoleClient, initial stackops.JobStatus) error {
	seen := make(map[string]string, len(initial.Steps))
	report := func(job stackops.JobStatus) {
		for i, s := range job.Steps {
			prev := seen[s.Component]
			if prev == s.Phase {
				continue
			}
			seen[s.Component] = s.Phase
			switch s.Phase {
			case "installing":
				_, _ = fmt.Fprintf(out, "  [%d/%d] Installing %s (%s %s)...\n", i+1, len(job.Steps), s.Component, s.Chart, s.Version)
			case "succeeded":
				_, _ = fmt.Fprintf(out, "  [%d/%d] Ready      %s\n", i+1, len(job.Steps), s.Component)
			case "failed":
				_, _ = fmt.Fprintf(out, "  [%d/%d] Failed     %s: %s\n", i+1, len(job.Steps), s.Component, s.Message)
			}
		}
	}
	report(initial)
	if initial.Phase == "succeeded" {
		return nil
	}
	if initial.Phase == "failed" {
		return fmt.Errorf("stack install failed: %s", initial.Error)
	}

	ticker := time.NewTicker(2 * time.Second)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			st, err := api.GetStackStatus(ctx)
			if err != nil || st.Job == nil {
				continue
			}
			report(*st.Job)
			switch st.Job.Phase {
			case "succeeded":
				return nil
			case "failed":
				return fmt.Errorf("stack install failed: %s", st.Job.Error)
			}
		}
	}
}

func exportGitOpsCommand() *cobra.Command {
	flags := &stackInstallFlags{}
	var outDir string
	cmd := &cobra.Command{
		Use:   "export-gitops",
		Short: "Export declarative Plugin CR manifests for GitOps (ArgoCD / Flux)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			plan, _, _, err := resolveStackPlan(cmd.Context(), flags, stack.ClusterEnv{})
			if err != nil {
				return err
			}
			files, err := stack.ExportGitOps(plan, outDir)
			if err != nil {
				return err
			}
			for _, f := range files {
				if _, err := fmt.Fprintln(cmd.OutOrStdout(), f); err != nil {
					return err
				}
			}
			return nil
		},
	}
	flags.bind(cmd, false)
	cmd.Flags().StringVarP(&outDir, "output", "o", "./gitops", "Output directory for exported manifests")
	return cmd
}

func stackStatusCommand(options *Options) *cobra.Command {
	var namespace string
	cmd := &cobra.Command{
		Use:   "status",
		Short: "Show ModelSphere releases, Plugin CRs, and ChartMuseum status via Console API",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			api, err := newConsoleClient(cmd.Context(), options, namespace, "console-console")
			if err != nil {
				return err
			}
			st, err := api.GetStackStatus(cmd.Context())
			if err != nil {
				return err
			}
			return writeStackStatus(cmd.OutOrStdout(), st)
		},
	}
	cmd.Flags().StringVarP(&namespace, "namespace", "n", stack.DefaultNamespace, "ModelSphere namespace")
	return cmd
}

func writeStackStatus(w io.Writer, st stackops.StackStatus) error {
	tw := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	if _, err := fmt.Fprintln(tw, "RELEASE\tNAMESPACE\tCHART\tSTATUS"); err != nil {
		return err
	}
	for _, r := range st.Releases {
		if _, err := fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", r.Name, r.Namespace, r.Chart, r.Status); err != nil {
			return err
		}
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	if len(st.Plugins) > 0 {
		if _, err := fmt.Fprintln(w); err != nil {
			return err
		}
		ptw := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
		if _, err := fmt.Fprintln(ptw, "PLUGIN\tVERSION\tRELEASE\tPHASE\tFRONTEND"); err != nil {
			return err
		}
		for _, p := range st.Plugins {
			fe := "-"
			if p.Distributed {
				fe = "distributed"
			}
			if _, err := fmt.Fprintf(ptw, "%s\t%s\t%s\t%s\t%s\n", p.Name, p.Version, p.ReleaseName, p.Phase, fe); err != nil {
				return err
			}
		}
		if err := ptw.Flush(); err != nil {
			return err
		}
	}
	if len(st.Charts) > 0 {
		_, _ = fmt.Fprintf(w, "\nChartMuseum (%d charts): %s\n", len(st.Charts), strings.Join(st.Charts, ", "))
	}
	if st.Job != nil {
		_, _ = fmt.Fprintf(w, "Last install job: %s (%s)\n", st.Job.ID, st.Job.Phase)
	}
	return nil
}

func writeInstallPlan(w io.Writer, plan *stack.InstallPlan) error {
	if _, err := fmt.Fprintf(w, "BOM: %s  Namespace: %s", plan.BOMVersion, plan.Namespace); err != nil {
		return err
	}
	if plan.Mirror != "" {
		if _, err := fmt.Fprintf(w, "  Mirror: %s", plan.Mirror); err != nil {
			return err
		}
	}
	if plan.ChartRepo != "" {
		if _, err := fmt.Fprintf(w, "  ChartRepo: %s", plan.ChartRepo); err != nil {
			return err
		}
	}
	if plan.Registry != "" {
		if _, err := fmt.Fprintf(w, "  Registry: %s", plan.Registry); err != nil {
			return err
		}
	}
	if _, err := fmt.Fprintln(w); err != nil {
		return err
	}
	tw := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	if _, err := fmt.Fprintln(tw, "ORDER\tCOMPONENT\tCHART\tVERSION\tNAMESPACE\tPLUGIN CR"); err != nil {
		return err
	}
	for i, step := range plan.Steps {
		cr := "-"
		if step.PluginCR != nil {
			cr = step.PluginCR.Name
		}
		if _, err := fmt.Fprintf(tw, "%d\t%s\t%s\t%s\t%s\t%s\n", i+1, step.Component.Name, step.ChartRef, step.Version, step.Namespace, cr); err != nil {
			return err
		}
	}
	return tw.Flush()
}

func detectClusterEnv(ctx context.Context, client kubernetes.Interface) (stack.ClusterEnv, string) {
	env := stack.ClusterEnv{Detected: true}
	var nodeIP string
	if nodes, err := client.CoreV1().Nodes().List(ctx, metav1.ListOptions{}); err == nil {
		env.SingleNode = len(nodes.Items) <= 1
		for _, n := range nodes.Items {
			for _, addr := range n.Status.Addresses {
				if addr.Type == corev1.NodeInternalIP && addr.Address != "" {
					nodeIP = addr.Address
					break
				}
			}
			if nodeIP != "" {
				break
			}
		}
	}
	if scs, err := client.StorageV1().StorageClasses().List(ctx, metav1.ListOptions{}); err == nil {
		env.HasStorageClass = len(scs.Items) > 0
	}
	return env, nodeIP
}

func embeddedConsoleChartVersion() string {
	data, err := helmassets.ConsoleChart.ReadFile("console/Chart.yaml")
	if err != nil {
		return ""
	}
	var meta struct {
		Version string `yaml:"version"`
	}
	if err := yaml.Unmarshal(data, &meta); err != nil {
		return ""
	}
	return strings.TrimSpace(meta.Version)
}

func extractEmbeddedConsoleChart() (string, error) {
	dir, err := os.MkdirTemp("", "modelsphere-console-chart-*")
	if err != nil {
		return "", err
	}
	err = fs.WalkDir(helmassets.ConsoleChart, "console", func(p string, d fs.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		rel := strings.TrimPrefix(p, "console")
		rel = strings.TrimPrefix(rel, "/")
		if rel == "" {
			return nil
		}
		target := filepath.Join(dir, rel)
		if d.IsDir() {
			return os.MkdirAll(target, 0o755)
		}
		data, err := helmassets.ConsoleChart.ReadFile(p)
		if err != nil {
			return err
		}
		if rel == "Chart.yaml" {
			if idx := strings.Index(string(data), "\ndependencies:"); idx >= 0 {
				data = data[:idx+1]
			}
		}
		return os.WriteFile(target, data, 0o600)
	})
	if err != nil {
		_ = os.RemoveAll(dir)
		return "", err
	}
	return dir, nil
}

func resolveConsoleNodePort(ctx context.Context, client kubernetes.Interface, namespace string) int32 {
	svc, err := client.CoreV1().Services(namespace).Get(ctx, "console-console", metav1.GetOptions{})
	if err != nil {
		return 0
	}
	for _, p := range svc.Spec.Ports {
		if p.NodePort > 0 {
			return p.NodePort
		}
	}
	return 0
}
