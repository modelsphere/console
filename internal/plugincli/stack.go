package plugincli

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"text/tabwriter"
	"time"

	helmassets "github.com/modelsphere/console/helm"
	"github.com/modelsphere/console/internal/stack"
	"github.com/spf13/cobra"
	"gopkg.in/yaml.v3"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	sigyaml "sigs.k8s.io/yaml"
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
	nodePort          int
	skipCheck         bool
	skipPasswordReset bool
	dryRun            bool
	wait              bool
}

func (f *stackInstallFlags) bind(cmd *cobra.Command, withApplyFlags bool) {
	cmd.Flags().StringVar(&f.mirror, "mirror", "", "Mirror preset from BOM: global or cn")
	cmd.Flags().StringVar(&f.chartRepo, "chart-repo", "", "Unified ChartMuseum / Helm chart repository URL for all BOM charts")
	cmd.Flags().StringVar(&f.registry, "registry", "", "Override image registry prefix")
	cmd.Flags().StringVar(&f.seedImage, "seed-image", "", "Pre-packaged ChartMuseum seed image carrying ModelSphere charts")
	cmd.Flags().StringVar(&f.offlineDir, "offline", "", "Local air-gapped bundle directory containing charts/*.tgz")
	cmd.Flags().StringVarP(&f.namespace, "namespace", "n", "", "Target namespace (default: modelsphere-system)")
	cmd.Flags().StringVarP(&f.siteFile, "site", "f", "", "External site configuration YAML")
	cmd.Flags().StringVar(&f.bomFile, "bom", "", "Override Release BOM YAML file")
	if withApplyFlags {
		cmd.Flags().IntVar(&f.nodePort, "node-port", 30370, "Console NodePort (0 lets Kubernetes pick a port)")
		cmd.Flags().BoolVar(&f.skipCheck, "skip-check", false, "Skip automatic cluster environment check before installing")
		cmd.Flags().BoolVar(&f.skipPasswordReset, "skip-password-reset", false, "Skip forced admin password reset on first login (for dev/test clusters)")
		cmd.Flags().BoolVar(&f.dryRun, "dry-run", false, "Resolve and print the install plan without mutating the cluster")
		cmd.Flags().BoolVar(&f.wait, "wait", true, "Wait for each Helm release to become ready")
	}
}

func resolveStackPlan(f *stackInstallFlags, env stack.ClusterEnv) (*stack.InstallPlan, error) {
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
		return nil, err
	}
	var site *stack.SiteConfig
	if f.siteFile != "" {
		site, err = stack.LoadSiteConfig(f.siteFile)
		if err != nil {
			return nil, err
		}
	}
	env.NodePort = f.nodePort
	env.SkipPasswordReset = f.skipPasswordReset
	mirror := f.mirror
	if mirror == "" && isCNZoneEnv() {
		mirror = "cn"
	}
	return stack.ResolvePlan(bom, stack.PlanOptions{
		Mirror:     mirror,
		ChartRepo:  f.chartRepo,
		Registry:   f.registry,
		SeedImage:  f.seedImage,
		OfflineDir: f.offlineDir,
		Namespace:  f.namespace,
		Cluster:    env,
		Site:       site,
	})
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
				plan, err := resolveStackPlan(flags, stack.ClusterEnv{})
				if err != nil {
					return err
				}
				return writeInstallPlan(cmd.OutOrStdout(), plan)
			}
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
			if !flags.skipCheck {
				if err := runEnvironmentCheck(cmd.Context(), client, runner, cmd.OutOrStdout()); err != nil {
					return err
				}
				_, _ = fmt.Fprintln(cmd.OutOrStdout())
			}
			env, nodeIP := detectClusterEnv(cmd.Context(), client)
			plan, err := resolveStackPlan(flags, env)
			if err != nil {
				return err
			}
			return executeStackPlan(cmd.Context(), cmd.OutOrStdout(), runner, client, options, plan, flags.wait, nodeIP)
		},
	}
	flags.bind(cmd, true)
	return cmd
}

func exportGitOpsCommand() *cobra.Command {
	flags := &stackInstallFlags{}
	var outDir string
	cmd := &cobra.Command{
		Use:   "export-gitops",
		Short: "Export declarative Plugin CR manifests for GitOps (ArgoCD / Flux)",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			plan, err := resolveStackPlan(flags, stack.ClusterEnv{})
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
		Short: "Show installed ModelSphere Helm releases and Plugin CR states",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			runner, err := options.runner()
			if err != nil {
				return err
			}
			releases, err := runner.ListReleasesInNamespace(cmd.Context(), namespace)
			if err != nil {
				return err
			}
			plugins, pluginErr := runner.Registrations(cmd.Context())
			tw := tabwriter.NewWriter(cmd.OutOrStdout(), 0, 4, 2, ' ', 0)
			if _, err := fmt.Fprintf(tw, "RELEASE\tNAMESPACE\tCHART\tSTATUS\n"); err != nil {
				return err
			}
			for _, r := range releases {
				if _, err := fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", r.Name, r.Namespace, r.Chart, r.Status); err != nil {
					return err
				}
			}
			if err := tw.Flush(); err != nil {
				return err
			}
			if pluginErr == nil && len(plugins) > 0 {
				if _, err := fmt.Fprintln(cmd.OutOrStdout()); err != nil {
					return err
				}
				return runList(cmd.Context(), cmd.OutOrStdout(), options)
			}
			return nil
		},
	}
	cmd.Flags().StringVarP(&namespace, "namespace", "n", stack.DefaultNamespace, "ModelSphere namespace")
	return cmd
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

func executeStackPlan(ctx context.Context, out io.Writer, runner Runner, client kubernetes.Interface, options *Options, plan *stack.InstallPlan, wait bool, nodeIP string) error {
	if err := writeInstallPlan(out, plan); err != nil {
		return err
	}

	if plan.InferenceNamespace != "" {
		if err := ensureNamespace(ctx, client, plan.InferenceNamespace); err != nil {
			return err
		}
	}

	var (
		consoleChartDir string
		consoleValues   string
		inClusterRepo   string
		stopPortForward func()
	)
	defer func() {
		if stopPortForward != nil {
			stopPortForward()
		}
		if consoleChartDir != "" {
			_ = os.RemoveAll(consoleChartDir)
		}
		if consoleValues != "" {
			_ = os.Remove(consoleValues)
		}
	}()

	for i, step := range plan.Steps {
		chartRef := step.ChartRef
		repo := step.Repository
		version := step.Version

		// Bootstrap Console from embedded helm/console when no external chart-repo/offline dir is given.
		if step.Component.Name == "console" && plan.OfflineDir == "" && plan.ChartRepo == "" {
			extracted, err := extractEmbeddedConsoleChart()
			if err != nil {
				return fmt.Errorf("extract embedded console chart: %w", err)
			}
			consoleChartDir = extracted
			if err := applyDirectoryManifests(ctx, runner, filepath.Join(consoleChartDir, "crds")); err != nil {
				return fmt.Errorf("apply console CRDs: %w", err)
			}
			chartRef = consoleChartDir
			repo = ""
			version = ""
		} else if step.Component.Name != "console" && inClusterRepo != "" {
			chartRef = step.Component.Chart
			repo = inClusterRepo
		}

		if _, err := fmt.Fprintf(out, "\n[%d/%d] Installing %s (%s %s) in %s...\n", i+1, len(plan.Steps), step.Component.Name, chartRef, step.Version, step.Namespace); err != nil {
			return err
		}

		stepValues := step.Values
		// Avoid Helm ownership conflict if an existing non-Helm LLMScaler CRD is present.
		if step.Component.Name == "llmscaleoperator" && hasUnmanagedCRD(ctx, runner, "llmscalers.autoscaling.modelsphere.dev", step.ReleaseName, step.Namespace) {
			stepValues = mergeNestedMap(stepValues, map[string]any{"crd": map[string]any{"enabled": false}})
		}

		var valuesFiles []string
		if len(stepValues) > 0 {
			data, err := yaml.Marshal(stepValues)
			if err != nil {
				return fmt.Errorf("encode values for %s: %w", step.Component.Name, err)
			}
			tmpPath, err := writeProtectedValues(data)
			if err != nil {
				return err
			}
			if step.Component.Name == "console" {
				consoleValues = tmpPath
			} else {
				defer os.Remove(tmpPath)
			}
			valuesFiles = append(valuesFiles, tmpPath)
		}

		if err := runner.UpgradeStackChart(ctx, step.ReleaseName, chartRef, repo, version, step.Namespace, valuesFiles, wait, options.Timeout); err != nil {
			return fmt.Errorf("install %s: %w", step.Component.Name, err)
		}

		// After Console + built-in ChartMuseum become ready, open an ephemeral port-forward
		// so all subsequent charts install straight from the seeded in-cluster ChartMuseum.
		if step.Component.Name == "console" && plan.OfflineDir == "" && plan.ChartRepo == "" && len(plan.Steps) > 1 {
			url, stop, err := startChartMuseumPortForward(ctx, runner, step.Namespace, "svc/console-console-chartmuseum")
			if err != nil {
				return fmt.Errorf("connect to in-cluster ChartMuseum: %w", err)
			}
			inClusterRepo = url
			stopPortForward = stop
			_, _ = fmt.Fprintf(out, "  Connected to in-cluster ChartMuseum (%s)\n", url)
		}

		// After Swiss installs, refresh Console ReverseProxy so it picks up Secret/swissd-auth
		// and seed default ConfigMap/swissd-profile if not already configured.
		if step.Component.Name == "swiss" {
			if err := ensureDefaultSwissProfile(ctx, client, step.Namespace, plan.InferenceNamespace); err != nil {
				return fmt.Errorf("initialize swissd-profile: %w", err)
			}
			if consoleChartDir != "" {
				var refreshVals []string
				if consoleValues != "" {
					refreshVals = []string{consoleValues}
				}
				if err := runner.UpgradeStackChart(ctx, "console", consoleChartDir, "", "", plan.Namespace, refreshVals, wait, options.Timeout); err != nil {
					return fmt.Errorf("refresh console ReverseProxy for swiss: %w", err)
				}
			}
		}

		if step.PluginCR != nil && !step.SelfRegisters {
			cr := step.PluginCR.DeepCopy()
			if inClusterRepo != "" {
				cr.Spec.Chart.Repository = fmt.Sprintf("http://console-console-chartmuseum.%s.svc.cluster.local:8080", plan.Namespace)
			}
			rawCR, err := sigyaml.Marshal(cr)
			if err != nil {
				return fmt.Errorf("encode Plugin CR for %s: %w", step.Component.Name, err)
			}
			if err := runner.ApplyManifest(ctx, rawCR); err != nil {
				return fmt.Errorf("register Plugin CR %s: %w", cr.Name, err)
			}
		}
	}

	waitForPluginsInstalled(ctx, runner, 45*time.Second)

	consolePort := resolveConsoleNodePort(ctx, client, plan.Namespace)
	if _, err := fmt.Fprintf(out, "\nModelSphere (%s) installed in %s.\n", plan.BOMVersion, plan.Namespace); err != nil {
		return err
	}
	if nodeIP != "" && consolePort > 0 {
		_, _ = fmt.Fprintf(out, "Console URL : http://%s:%d/\n", nodeIP, consolePort)
	}
	_, _ = fmt.Fprintf(out, "Default user: admin / P@88w0rd\n")
	_, _ = fmt.Fprintf(out, "Verify state: modelsphere status -n %s\n", plan.Namespace)
	return nil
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

func ensureNamespace(ctx context.Context, client kubernetes.Interface, name string) error {
	_, err := client.CoreV1().Namespaces().Get(ctx, name, metav1.GetOptions{})
	if err == nil {
		return nil
	}
	if !apierrors.IsNotFound(err) {
		return fmt.Errorf("check namespace %s: %w", name, err)
	}
	_, err = client.CoreV1().Namespaces().Create(ctx, &corev1.Namespace{
		ObjectMeta: metav1.ObjectMeta{Name: name},
	}, metav1.CreateOptions{})
	if err != nil && !apierrors.IsAlreadyExists(err) {
		return fmt.Errorf("create namespace %s: %w", name, err)
	}
	return nil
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
		// Strip optional swiss subchart dependency so offline/standalone installation succeeds.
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

func applyDirectoryManifests(ctx context.Context, runner Runner, dir string) error {
	_, err := runner.kubectl(ctx, "apply", "-f", dir)
	return err
}

func startChartMuseumPortForward(ctx context.Context, runner Runner, namespace, resource string) (string, func(), error) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", nil, err
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()

	args := append(runner.kubectlFlags(), "-n", namespace, "port-forward", resource, fmt.Sprintf("%d:8080", port))
	pfCtx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(pfCtx, runner.KubectlPath, args...)
	cmd.Stdout = io.Discard
	cmd.Stderr = io.Discard
	if err := cmd.Start(); err != nil {
		cancel()
		return "", nil, err
	}
	stop := func() {
		cancel()
		_ = cmd.Wait()
	}

	baseURL := fmt.Sprintf("http://127.0.0.1:%d", port)
	httpClient := &http.Client{Timeout: 3 * time.Second}
	deadline := time.Now().Add(45 * time.Second)
	for time.Now().Before(deadline) {
		resp, err := httpClient.Get(baseURL + "/api/charts")
		if err == nil {
			body, _ := io.ReadAll(resp.Body)
			_ = resp.Body.Close()
			if resp.StatusCode == http.StatusOK {
				var catalog map[string]any
				if json.Unmarshal(body, &catalog) == nil && len(catalog) > 0 {
					return baseURL, stop, nil
				}
			}
		}
		time.Sleep(500 * time.Millisecond)
	}
	stop()
	return "", nil, fmt.Errorf("timed out waiting for %s/%s to serve seeded charts", namespace, resource)
}

func ensureDefaultSwissProfile(ctx context.Context, client kubernetes.Interface, namespace, inferenceNS string) error {
	const cmName = "swissd-profile"
	_, err := client.CoreV1().ConfigMaps(namespace).Get(ctx, cmName, metav1.GetOptions{})
	if err == nil {
		return nil // Never clobber an existing site profile edited by the operator.
	}
	if !apierrors.IsNotFound(err) {
		return err
	}
	clusterName := "modelsphere"
	if nodes, err := client.CoreV1().Nodes().List(ctx, metav1.ListOptions{}); err == nil && len(nodes.Items) > 0 {
		clusterName = nodes.Items[0].Name
	}
	profileYAML := fmt.Sprintf(`name: %s
namespace: %s
chartRepo: http://console-console-chartmuseum.%s.svc.cluster.local:8080/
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
`, clusterName, inferenceNS, namespace, namespace, namespace, namespace, namespace, namespace)
	_, err = client.CoreV1().ConfigMaps(namespace).Create(ctx, &corev1.ConfigMap{
		ObjectMeta: metav1.ObjectMeta{Name: cmName, Namespace: namespace},
		Data:       map[string]string{"profile.yaml": profileYAML},
	}, metav1.CreateOptions{})
	if err != nil && !apierrors.IsAlreadyExists(err) {
		return err
	}
	return nil
}

func hasUnmanagedCRD(ctx context.Context, runner Runner, crdName, releaseName, namespace string) bool {
	out, err := runner.kubectl(ctx, "get", "crd", crdName, "-o", "json")
	if err != nil {
		return false
	}
	var crd struct {
		Metadata struct {
			Labels      map[string]string `json:"labels"`
			Annotations map[string]string `json:"annotations"`
		} `json:"metadata"`
	}
	if json.Unmarshal(out, &crd) != nil {
		return false
	}
	return crd.Metadata.Labels["app.kubernetes.io/managed-by"] != "Helm" ||
		crd.Metadata.Annotations["meta.helm.sh/release-name"] != releaseName ||
		crd.Metadata.Annotations["meta.helm.sh/release-namespace"] != namespace
}

func mergeNestedMap(base, extra map[string]any) map[string]any {
	out := make(map[string]any, len(base)+len(extra))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range extra {
		out[k] = v
	}
	return out
}

func waitForPluginsInstalled(ctx context.Context, runner Runner, timeout time.Duration) {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		regs, err := runner.Registrations(ctx)
		if err == nil && len(regs) > 0 {
			allReady := true
			for _, r := range regs {
				if !strings.EqualFold(string(r.Status.Phase), "Installed") {
					allReady = false
					break
				}
			}
			if allReady {
				return
			}
		}
		time.Sleep(2 * time.Second)
	}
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
