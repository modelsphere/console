package plugincli

import (
	"bufio"
	"context"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"text/tabwriter"
	"time"

	pluginapi "github.com/modelsphere/console/api/plugin/v1alpha1"
	"github.com/modelsphere/console/internal/pluginpackage"
	"github.com/modelsphere/console/internal/stack"
	"github.com/modelsphere/console/internal/version"
	"github.com/spf13/cobra"
	"gopkg.in/yaml.v3"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	sigyaml "sigs.k8s.io/yaml"
)

// Options contains process-wide CLI settings and command dependencies.
type Options struct {
	ConfigPath  string
	Kubeconfig  string
	Context     string
	ConsoleURL  string
	Token       string
	HelmPath    string
	KubectlPath string
	LogWriter   io.Writer
	Verbosity   int
	Timeout     time.Duration
}

// New returns the ModelSphere CLI root command.
func New() *cobra.Command {
	options := &Options{
		Kubeconfig:  os.Getenv("KUBECONFIG"),
		Context:     os.Getenv("KUBE_CONTEXT"),
		ConsoleURL:  os.Getenv("MODELSPHERE_CONSOLE_URL"),
		Token:       os.Getenv("MODELSPHERE_TOKEN"),
		HelmPath:    "helm",
		KubectlPath: "kubectl",
		LogWriter:   os.Stderr,
		Timeout:     5 * time.Minute,
	}
	root := &cobra.Command{Use: "modelsphere", Short: "ModelSphere platform tools", Version: version.Version, SilenceUsage: true, SilenceErrors: true}
	root.PersistentFlags().StringVar(&options.ConfigPath, "config", "", "ModelSphere config file")
	root.PersistentFlags().StringVar(&options.Kubeconfig, "kubeconfig", options.Kubeconfig, "Kubernetes config file")
	root.PersistentFlags().StringVar(&options.Context, "context", options.Context, "Kubernetes context")
	root.PersistentFlags().StringVar(&options.ConsoleURL, "console-url", options.ConsoleURL, "Console base URL for direct API calls (optional; auto-discovered via kubeconfig)")
	root.PersistentFlags().StringVar(&options.Token, "token", options.Token, "Console bearer token (optional; auto-minted via kubeconfig)")
	root.PersistentFlags().StringVar(&options.HelmPath, "helm", options.HelmPath, "Helm executable")
	root.PersistentFlags().StringVar(&options.KubectlPath, "kubectl", options.KubectlPath, "kubectl executable")
	root.PersistentFlags().IntVarP(&options.Verbosity, "verbosity", "v", 0, "log verbosity (0-10)")
	root.PersistentFlags().DurationVar(&options.Timeout, "timeout", options.Timeout, "External command timeout")
	root.AddCommand(
		checkCommand(options),
		stackInstallCommand(options),
		stackStatusCommand(options),
		exportGitOpsCommand(),
		pluginCommand(options),
	)
	return root
}

func pluginCommand(options *Options) *cobra.Command {
	command := &cobra.Command{Use: "plugin", Short: "Validate, package, upload, install and uninstall plugins"}
	command.AddCommand(validateCommand(), packageCommand(options), uploadCommand(options), listCommand(options), installCommand(options), uninstallCommand(options), registrationCommand(options))
	return command
}

func listCommand(options *Options) *cobra.Command {
	return &cobra.Command{
		Use:   "list",
		Short: "List plugins registered with Console",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			return runList(cmd.Context(), cmd.OutOrStdout(), options)
		},
	}
}

func validateCommand() *cobra.Command {
	return &cobra.Command{
		Use:   "validate <chart-or-package>",
		Short: "Validate a ModelSphere plugin package",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			artifact, err := pluginpackage.Inspect(args[0])
			if err != nil {
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Valid: %s %s (Chart %s %s)\n", artifact.Manifest.Name, artifact.Manifest.Version, artifact.Chart.Name, artifact.Chart.Version)
			if err == nil && artifact.FrontendBytes > pluginpackage.FrontendSizeWarningBytes {
				_, _ = fmt.Fprintf(cmd.ErrOrStderr(), "Warning: frontend/ assets total %d KiB (>512 KiB); externalize shared libraries via Console SDK or serve heavy static assets from the plugin image via ReverseProxy to avoid Helm Secret size limits.\n", artifact.FrontendBytes/1024)
			}
			return err
		},
	}
}

func packageCommand(options *Options) *cobra.Command {
	var destination string
	var force bool
	command := &cobra.Command{
		Use:   "package <chart-directory>",
		Short: "Validate and package a plugin Chart",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			artifact, err := pluginpackage.Inspect(args[0])
			if err != nil {
				return err
			}
			runner, err := options.runner()
			if err != nil {
				return err
			}
			if err := runner.Lint(cmd.Context(), args[0]); err != nil {
				return fmt.Errorf("lint plugin Chart: %w", err)
			}
			if err := os.MkdirAll(destination, 0755); err != nil {
				return fmt.Errorf("create package destination: %w", err)
			}
			output := filepath.Join(destination, artifact.Chart.Name+"-"+artifact.Chart.Version+".tgz")
			packageDestination := destination
			if _, err := os.Stat(output); err == nil {
				if !force {
					return fmt.Errorf("package already exists at %s; use --force to replace it or --destination with a new directory", output)
				}
				packageDestination, err = os.MkdirTemp(destination, ".modelsphere-package-")
				if err != nil {
					return fmt.Errorf("create temporary package destination: %w", err)
				}
				defer os.RemoveAll(packageDestination)
			} else if !os.IsNotExist(err) {
				return fmt.Errorf("check package output %s: %w", output, err)
			}
			if err := runner.Package(cmd.Context(), args[0], packageDestination); err != nil {
				return fmt.Errorf("package plugin Chart: %w", err)
			}
			generated := filepath.Join(packageDestination, artifact.Chart.Name+"-"+artifact.Chart.Version+".tgz")
			if _, err := pluginpackage.Inspect(generated); err != nil {
				return fmt.Errorf("validate generated package: %w", err)
			}
			if packageDestination != destination {
				if err := os.Rename(generated, output); err != nil {
					return fmt.Errorf("move generated package to %s: %w", output, err)
				}
			}
			if _, err := pluginpackage.Inspect(output); err != nil {
				return fmt.Errorf("validate generated package: %w", err)
			}
			_, err = fmt.Fprintln(cmd.OutOrStdout(), output)
			return err
		},
	}
	command.Flags().StringVarP(&destination, "destination", "d", ".", "Output directory")
	command.Flags().BoolVar(&force, "force", false, "Replace an existing package after a successful rebuild")
	return command
}

type lifecycleFlags struct {
	consoleRelease     string
	consoleNamespace   string
	consoleChart       string
	pluginRelease      string
	pluginNamespace    string
	platformValuesFile string
	chartRepo          string
	chartVersion       string
	versionsFile       string
	register           bool
	skipCompatCheck    bool
	values             []string
	wait               bool
	yes                bool
}

const defaultPluginChartRepo = "https://modelsphere.github.io/helm-charts"

type pluginShorthand struct {
	Chart       string
	VersionsKey string
}

var knownPluginShorthands = map[string]pluginShorthand{
	"model-store":              {Chart: "model-store", VersionsKey: "modelStore"},
	"model-files":              {Chart: "model-store", VersionsKey: "modelStore"},
	"inference-fleets":         {Chart: "console-inference-fleets", VersionsKey: "consoleInferenceFleets"},
	"console-inference-fleets": {Chart: "console-inference-fleets", VersionsKey: "consoleInferenceFleets"},
	"canary":                   {Chart: "canaryd", VersionsKey: "canary"},
	"canaryd":                  {Chart: "canaryd", VersionsKey: "canary"},
}

func resolvePluginShorthand(input string) (string, string) {
	if s, ok := knownPluginShorthands[input]; ok {
		return s.Chart, s.VersionsKey
	}
	return input, input
}

func isBarePluginName(input string) bool {
	if input == "" || strings.HasPrefix(input, "oci://") || strings.Contains(input, "://") {
		return false
	}
	if strings.ContainsAny(input, `/\`) || strings.HasSuffix(input, ".tgz") {
		return false
	}
	info, err := os.Stat(input)
	if err == nil {
		if !info.IsDir() {
			return false
		}
		// Only treat a bare name matching a local directory as a local chart path
		// when it actually looks like a Helm chart or plugin directory; otherwise
		// an unrelated checkout directory (e.g. ./model-store in a monorepo parent)
		// would shadow the short name.
		if hasLocalPluginMarker(input) {
			return false
		}
	}
	return true
}

func hasLocalPluginMarker(dir string) bool {
	for _, marker := range []string{"Chart.yaml", "plugin.yaml"} {
		if _, err := os.Stat(filepath.Join(dir, marker)); err == nil {
			return true
		}
	}
	return false
}

func (flags *lifecycleFlags) bind(command *cobra.Command, install bool) {
	command.Flags().StringVar(&flags.consoleRelease, "console-release", "", "Existing Console Helm release")
	command.Flags().StringVar(&flags.consoleNamespace, "console-namespace", "", "Console release namespace")
	command.Flags().StringVar(&flags.pluginNamespace, "plugin-namespace", "", "Plugin release namespace; defaults to Console namespace")
	command.Flags().BoolVar(&flags.wait, "wait", true, "Wait for the plugin Helm release")
	if !install {
		command.Flags().BoolVar(&flags.yes, "yes", false, "Skip uninstall confirmation")
	}
	if install {
		command.Flags().StringArrayVarP(&flags.values, "values", "f", nil, "Values file passed to the plugin Chart")
		command.Flags().StringVar(&flags.chartRepo, "repo", "", "Helm chart repository or ChartMuseum URL for installing by plugin name (default: https://modelsphere.github.io/helm-charts)")
		command.Flags().StringVar(&flags.chartVersion, "version", "", "Chart version when installing by name or oci:// reference")
		command.Flags().StringVar(&flags.versionsFile, "versions", "", "Component versions YAML (e.g. modelsphere environments/default.yaml) to resolve the plugin version")
		command.Flags().BoolVar(&flags.register, "register", false, "Automatically apply a Plugin CR after Helm installation if the chart does not register itself")
		command.Flags().BoolVar(&flags.skipCompatCheck, "skip-compat-check", false, "Skip plugin.yaml compatibility version checks")
	}
}

func installCommand(options *Options) *cobra.Command {
	flags := &lifecycleFlags{}
	command := &cobra.Command{
		Use:   "install <name|path|oci://>",
		Short: "Install or upgrade a plugin by short name (e.g. model-store, inference-fleets), local dir/.tgz, or oci://",
		Example: strings.TrimSpace(`
  modelsphere plugin install model-store
  modelsphere plugin install inference-fleets
  modelsphere plugin install model-store --versions environments/default.yaml
  modelsphere plugin install inference-fleets --repo http://chartmuseum.local:8080 --version 0.3.0
  modelsphere plugin install ./my-plugin-0.1.0.tgz --register`),
		Args: cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			return runInstall(cmd.Context(), cmd.OutOrStdout(), options, flags, args[0])
		},
	}
	flags.bind(command, true)
	return command
}

func uninstallCommand(options *Options) *cobra.Command {
	flags := &lifecycleFlags{}
	command := &cobra.Command{
		Use:   "uninstall [plugin]",
		Short: "Unregister and uninstall a plugin",
		Args:  cobra.MaximumNArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			plugin := ""
			if len(args) == 1 {
				plugin = args[0]
			}
			return runUninstall(cmd.Context(), cmd.InOrStdin(), cmd.OutOrStdout(), options, flags, plugin)
		},
	}
	flags.bind(command, false)
	return command
}

func (options *Options) runner() (Runner, error) {
	settings, err := loadSettings(options.ConfigPath)
	if err != nil {
		return Runner{}, err
	}
	if options.Kubeconfig == "" {
		options.Kubeconfig = settings.Kubeconfig
	}
	if options.Context == "" {
		options.Context = settings.Context
	}
	if options.Timeout <= 0 {
		return Runner{}, fmt.Errorf("--timeout must be positive")
	}
	if options.Verbosity < 0 || options.Verbosity > 10 {
		return Runner{}, fmt.Errorf("--verbosity must be between 0 and 10")
	}
	return Runner{
		HelmPath:       options.HelmPath,
		KubectlPath:    options.KubectlPath,
		Kubeconfig:     options.Kubeconfig,
		Context:        options.Context,
		LogWriter:      options.LogWriter,
		Verbosity:      options.Verbosity,
		CommandTimeout: options.Timeout,
	}, nil
}

func resolveLifecycle(ctx context.Context, options *Options, flags *lifecycleFlags) (Settings, lifecycleFlags, Runner, error) {
	settings, err := loadSettings(options.ConfigPath)
	if err != nil {
		return Settings{}, lifecycleFlags{}, Runner{}, err
	}
	runner, err := options.runner()
	if err != nil {
		return Settings{}, lifecycleFlags{}, Runner{}, err
	}
	if flags.consoleRelease == "" {
		flags.consoleRelease = settings.Console.Release
	}
	if flags.consoleNamespace == "" {
		flags.consoleNamespace = settings.Console.Namespace
	}
	if flags.consoleRelease == "" || flags.consoleNamespace == "" {
		release, err := discoverConsole(ctx, runner, flags.consoleRelease, flags.consoleNamespace)
		if err != nil {
			return Settings{}, lifecycleFlags{}, Runner{}, err
		}
		if flags.consoleRelease == "" {
			flags.consoleRelease = release.Name
		}
		if flags.consoleNamespace == "" {
			flags.consoleNamespace = release.Namespace
		}
		if flags.consoleChart == "" {
			flags.consoleChart = release.Chart
		}
	}
	if flags.pluginNamespace == "" {
		flags.pluginNamespace = flags.consoleNamespace
	}
	if flags.consoleRelease == "" || flags.consoleNamespace == "" || flags.pluginNamespace == "" {
		return Settings{}, lifecycleFlags{}, Runner{}, fmt.Errorf("Console release, namespace and plugin namespace are required")
	}
	return settings, *flags, runner, nil
}

func discoverConsole(ctx context.Context, runner Runner, releaseName, namespace string) (HelmRelease, error) {
	releases, err := runner.ListDeployedReleases(ctx)
	if err != nil {
		return HelmRelease{}, err
	}
	candidates := make([]HelmRelease, 0, len(releases))
	for _, release := range releases {
		if !isConsoleRelease(release) || !strings.EqualFold(release.Status, "deployed") {
			continue
		}
		if releaseName != "" && release.Name != releaseName {
			continue
		}
		if namespace != "" && release.Namespace != namespace {
			continue
		}
		candidates = append(candidates, release)
	}
	if len(candidates) == 1 {
		return candidates[0], nil
	}
	if len(candidates) == 0 {
		return HelmRelease{}, fmt.Errorf("cannot discover a deployed Console Helm release; use --console-release and --console-namespace")
	}
	identities := make([]string, 0, len(candidates))
	for _, candidate := range candidates {
		identities = append(identities, candidate.Name+" / "+candidate.Namespace)
	}
	return HelmRelease{}, fmt.Errorf("found multiple Console Helm releases (%s); use --console-release and --console-namespace", strings.Join(identities, ", "))
}

func isConsoleRelease(release HelmRelease) bool {
	return strings.HasPrefix(release.Chart, "console-") || release.Name == "console" || strings.HasPrefix(release.Name, "modelsphere-console")
}

type consoleValues struct {
	ImagePullSecrets []imagePullSecret   `yaml:"imagePullSecrets,omitempty"`
	ExternalSwiss    externalSwissValues `yaml:"externalSwiss,omitempty"`
	Swiss            bundledSwissValues  `yaml:"swiss,omitempty"`
	Platform         platformValues      `yaml:"platform,omitempty"`
}

type bundledSwissValues struct {
	Enabled          bool                  `yaml:"enabled,omitempty"`
	NameOverride     string                `yaml:"nameOverride,omitempty"`
	FullnameOverride string                `yaml:"fullnameOverride,omitempty"`
	Service          bundledSwissService   `yaml:"service,omitempty"`
	Auth             bundledSwissAuthValue `yaml:"auth,omitempty"`
}

type bundledSwissService struct {
	Port int `yaml:"port,omitempty"`
}

type bundledSwissAuthValue struct {
	Disabled       bool   `yaml:"disabled,omitempty"`
	ExistingSecret string `yaml:"existingSecret,omitempty"`
}

type externalSwissValues struct {
	URL      string                `yaml:"url,omitempty"`
	ProxyKey externalSwissProxyKey `yaml:"proxyKey,omitempty"`
}

type externalSwissProxyKey struct {
	SecretName string `yaml:"secretName,omitempty"`
	Key        string `yaml:"key,omitempty"`
}

type platformValues struct {
	InferenceNamespaces []string `yaml:"inferenceNamespaces,omitempty"`
}

type pluginCapabilityValues struct {
	Consumed consumedValues `yaml:"consumed,omitempty"`
}

type imagePullSecret struct {
	Name string `yaml:"name"`
}

func loadConsoleValues(ctx context.Context, runner Runner, release, namespace string) (consoleValues, error) {
	data, err := runner.GetValues(ctx, release, namespace)
	if err != nil {
		return consoleValues{}, fmt.Errorf("read Console release values: %w", err)
	}
	var values consoleValues
	if err := yaml.Unmarshal(data, &values); err != nil {
		return consoleValues{}, fmt.Errorf("parse Console release values: %w", err)
	}
	return values, nil
}

// writeConsumedValues writes the capability values a package consumes to a
// protected temporary values file. Nothing bound means no file.
func writeConsumedValues(consumed consumedValues) (string, error) {
	if len(consumed) == 0 {
		return "", nil
	}
	data, err := yaml.Marshal(pluginCapabilityValues{Consumed: consumed})
	if err != nil {
		return "", fmt.Errorf("encode consumed capability values: %w", err)
	}
	return writeProtectedValues(data)
}

// writeProtectedValues keeps resolved values, which may reference secrets, out
// of the default umask.
func writeProtectedValues(data []byte) (string, error) {
	file, err := os.CreateTemp("", "modelsphere-plugin-values-*.yaml")
	if err != nil {
		return "", fmt.Errorf("create plugin capability values: %w", err)
	}
	path := file.Name()
	if err := file.Chmod(0600); err != nil {
		file.Close()
		os.Remove(path)
		return "", fmt.Errorf("protect plugin capability values: %w", err)
	}
	if _, err := file.Write(data); err != nil {
		file.Close()
		os.Remove(path)
		return "", fmt.Errorf("write plugin capability values: %w", err)
	}
	if err := file.Close(); err != nil {
		os.Remove(path)
		return "", fmt.Errorf("close plugin capability values: %w", err)
	}
	return path, nil
}

func platformInferenceNamespaces(values consoleValues) []string {
	return append([]string(nil), values.Platform.InferenceNamespaces...)
}

func baseSwissURL(raw string) (string, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || parsed.Scheme == "" || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("must be an absolute URL without credentials, query or fragment")
	}
	path := strings.TrimSuffix(parsed.Path, "/")
	if path != "/api" {
		return "", fmt.Errorf("must end with /api (got %q)", parsed.Path)
	}
	parsed.Path = ""
	parsed.RawPath = ""
	return strings.TrimSuffix(parsed.String(), "/"), nil
}

func selectPlugin(choices []pluginChoice, selector string) (pluginChoice, error) {
	if selector == "" {
		return pluginChoice{}, fmt.Errorf("plugin identity is required")
	}
	for _, choice := range choices {
		if choice.identity() == selector {
			return choice, nil
		}
	}
	if identifierPattern.MatchString(selector) {
		var match *pluginChoice
		for index := range choices {
			if choices[index].Name != selector {
				continue
			}
			if match != nil {
				return pluginChoice{}, fmt.Errorf("plugin name %q is ambiguous; use group/name", selector)
			}
			match = &choices[index]
		}
		if match != nil {
			return *match, nil
		}
	}
	return pluginChoice{}, fmt.Errorf("plugin %q is not registered in Console", selector)
}

func runList(ctx context.Context, output io.Writer, options *Options) error {
	runner, err := options.runner()
	if err != nil {
		return err
	}
	plugins, err := runner.Registrations(ctx)
	if err != nil {
		return err
	}
	writer := tabwriter.NewWriter(output, 0, 4, 2, ' ', 0)
	if _, err := fmt.Fprintln(writer, "IDENTITY\tVERSION\tKIND\tRELEASE\tSTATUS"); err != nil {
		return err
	}
	for _, plugin := range plugins {
		identity, ok := pluginapi.ParsePluginResourceName(plugin.Name)
		if !ok {
			continue
		}
		version := "-"
		if plugin.Status.PluginMeta != nil {
			version = plugin.Status.PluginMeta.Version
		}
		status := string(plugin.Status.Phase)
		if status == "" {
			status = "Pending"
		}
		if !plugin.Spec.Enabled {
			status = "Disabled"
		}
		release := plugin.Spec.Chart.ReleaseName
		if release == "" {
			release = plugin.Name
		}
		if _, err := fmt.Fprintf(writer, "%s\t%s\tPlugin\t%s\t%s\n", identity.String(), version, release, status); err != nil {
			return err
		}
	}
	return writer.Flush()
}

func choosePlugin(input *bufio.Reader, output io.Writer, choices []pluginChoice) (pluginChoice, error) {
	if len(choices) == 0 {
		return pluginChoice{}, fmt.Errorf("no plugins are registered in Console")
	}
	for index, choice := range choices {
		version := choice.Version
		if version == "" {
			version = "-"
		}
		if _, err := fmt.Fprintf(output, "%d. %s %s release=%s\n", index+1, choice.identity(), version, choice.releaseName()); err != nil {
			return pluginChoice{}, err
		}
	}
	if _, err := fmt.Fprint(output, "Select plugin [1-", len(choices), "]: "); err != nil {
		return pluginChoice{}, err
	}
	line, err := input.ReadString('\n')
	if err != nil && len(strings.TrimSpace(line)) == 0 {
		return pluginChoice{}, fmt.Errorf("read plugin selection: %w", err)
	}
	choice, err := strconv.Atoi(strings.TrimSpace(line))
	if err != nil || choice < 1 || choice > len(choices) {
		return pluginChoice{}, fmt.Errorf("plugin selection must be a number from 1 to %d", len(choices))
	}
	return choices[choice-1], nil
}

func runInstall(ctx context.Context, output io.Writer, options *Options, flags *lifecycleFlags, input string) error {
	localInput := input
	if strings.HasPrefix(input, "oci://") || isBarePluginName(input) {
		runner, err := options.runner()
		if err != nil {
			return err
		}
		pullDir, err := os.MkdirTemp("", "modelsphere-plugin-pull-*")
		if err != nil {
			return fmt.Errorf("create plugin pull directory: %w", err)
		}
		defer os.RemoveAll(pullDir)
		version := strings.TrimSpace(flags.chartVersion)
		if strings.HasPrefix(input, "oci://") {
			pulled, err := runner.PullOCI(ctx, input, version, pullDir)
			if err != nil {
				return err
			}
			localInput = pulled
		} else {
			chartName, versionsKey := resolvePluginShorthand(input)
			if version == "" && strings.TrimSpace(flags.versionsFile) != "" {
				versions, err := stack.LoadVersionsFile(flags.versionsFile)
				if err != nil {
					return err
				}
				version = stack.LookupVersion(stack.Component{Name: input, Chart: chartName, VersionsKey: versionsKey}, versions)
			}
			repo := strings.TrimSpace(flags.chartRepo)
			if repo == "" {
				repo = strings.TrimSpace(os.Getenv("MODELSPHERE_CHART_REPO"))
			}
			if repo == "" {
				repo = strings.TrimSpace(os.Getenv("MODELSPHERE_CHARTMUSEUM_URL"))
			}
			if repo == "" {
				repo = defaultPluginChartRepo
			}
			pulled, err := runner.PullRepoChart(ctx, repo, chartName, version, pullDir)
			if err != nil {
				return err
			}
			localInput = pulled
		}
	}
	artifact, resolved, runner, err := prepareInstall(ctx, options, flags, localInput)
	if err != nil {
		return err
	}
	if resolved.platformValuesFile != "" {
		defer os.Remove(resolved.platformValuesFile)
	}
	if !resolved.skipCompatCheck && artifact.Manifest.Compatibility != nil {
		kubeVer := ""
		if cfg, cfgErr := runner.clientConfig(); cfgErr == nil {
			if client, clientErr := kubernetes.NewForConfig(cfg); clientErr == nil {
				if sv, svErr := client.Discovery().ServerVersion(); svErr == nil {
					kubeVer = sv.GitVersion
				}
			}
		}
		if err := checkCompatibility(artifact.Manifest.Compatibility, kubeVer, resolved.consoleChart); err != nil {
			return fmt.Errorf("compatibility check failed: %w", err)
		}
	}
	if err := runner.UpgradePlugin(ctx, resolved.pluginRelease, localInput, resolved.pluginNamespace, resolved.values, resolved.wait, options.Timeout); err != nil {
		return fmt.Errorf("install plugin runtime: %w", err)
	}
	registrations, listErr := runner.Registrations(ctx)
	identity := pluginapi.PluginIdentity{Group: artifact.Manifest.Group, Name: artifact.Manifest.Name}
	if resolved.register && !isHelmOwnedPlugin(identity, registrations, listErr) {
		resName, err := identity.ResourceName()
		if err != nil {
			return err
		}
		pluginCR := pluginapi.Plugin{
			TypeMeta:   metav1.TypeMeta{APIVersion: pluginapi.GroupVersion.String(), Kind: "Plugin"},
			ObjectMeta: metav1.ObjectMeta{Name: resName},
			Spec: pluginapi.PluginSpec{
				Type:    pluginapi.PluginTypeHelm,
				Scope:   "platform",
				Enabled: true,
				Version: artifact.Chart.Version,
				Chart: pluginapi.ChartConfig{
					Name:        artifact.Chart.Name,
					Namespace:   resolved.pluginNamespace,
					ReleaseName: resolved.pluginRelease,
				},
			},
		}
		rawCR, err := sigyaml.Marshal(pluginCR)
		if err != nil {
			return fmt.Errorf("encode Plugin CR: %w", err)
		}
		if err := runner.ApplyManifest(ctx, rawCR); err != nil {
			return fmt.Errorf("register Plugin CR %s: %w", resName, err)
		}
		registrations, listErr = runner.Registrations(ctx)
	}
	_, err = fmt.Fprintf(output, "Installed runtime: %s/%s %s\n%s\n", artifact.Manifest.Group, artifact.Manifest.Name, artifact.Manifest.Version, installOutcome(identity, registrations, listErr))
	return err
}

func isHelmOwnedPlugin(identity pluginapi.PluginIdentity, registrations []pluginapi.Plugin, listErr error) bool {
	if listErr != nil {
		return false
	}
	for _, registration := range registrations {
		if registration.Labels["app.kubernetes.io/managed-by"] != "Helm" {
			continue
		}
		if registered, ok := pluginapi.ParsePluginResourceName(registration.Name); ok && registered == identity {
			return true
		}
	}
	return false
}

// installOutcome reports whether the Chart registered itself. A Chart that ships
// the Plugin CR needs no follow-up; one that does not still needs the separate
// registration step, so the message must not claim otherwise.
func installOutcome(identity pluginapi.PluginIdentity, registrations []pluginapi.Plugin, listErr error) string {
	if listErr != nil {
		return "Registration is separate: create a Plugin CR to load it in Console."
	}
	for _, registration := range registrations {
		if registered, ok := pluginapi.ParsePluginResourceName(registration.Name); ok && registered == identity {
			return "Registered: Console serves the plugin."
		}
	}
	return "Registration is separate: create a Plugin CR to load it in Console."
}

func prepareInstall(ctx context.Context, options *Options, flags *lifecycleFlags, input string) (pluginpackage.Artifact, lifecycleFlags, Runner, error) {
	artifact, err := pluginpackage.Inspect(input)
	if err != nil {
		return pluginpackage.Artifact{}, lifecycleFlags{}, Runner{}, err
	}
	_, resolved, runner, err := resolveLifecycle(ctx, options, flags)
	if err != nil {
		return artifact, resolved, runner, err
	}
	values, err := loadConsoleValues(ctx, runner, resolved.consoleRelease, resolved.consoleNamespace)
	if err != nil {
		return artifact, resolved, runner, err
	}
	consumed, err := installConsumedCapabilities(ctx, runner, artifact.Manifest, values, resolved.consoleRelease, resolved.consoleNamespace, resolved.pluginNamespace)
	if err != nil {
		return artifact, resolved, runner, err
	}
	resolved.pluginRelease = artifact.Manifest.Name
	platformFile, err := writeConsumedValues(consumed)
	if err != nil {
		return artifact, resolved, runner, err
	}
	resolved.platformValuesFile = platformFile
	if platformFile != "" {
		resolved.values = append(resolved.values, platformFile)
	}
	return artifact, resolved, runner, nil
}

func runUninstall(ctx context.Context, input io.Reader, output io.Writer, options *Options, flags *lifecycleFlags, selector string) error {
	runner, err := options.runner()
	if err != nil {
		return err
	}
	registrations, err := runner.Registrations(ctx)
	if err != nil {
		return err
	}
	plugins := registrationChoices(registrations)
	reader := bufio.NewReader(input)
	selected, err := selectUninstallPlugin(reader, output, plugins, selector)
	if err != nil {
		return err
	}
	if !flags.yes {
		if err := confirmUninstall(reader, output, selected.identity()); err != nil {
			return err
		}
	}
	for _, registration := range registrations {
		identity, valid := pluginapi.ParsePluginResourceName(registration.Name)
		if !valid || identity.String() != selected.identity() {
			continue
		}
		if err := runner.RemoveRegistration(ctx, registration.Name); err != nil {
			return fmt.Errorf("remove plugin registration: %w; runtime was not uninstalled", err)
		}
		release := registration.Spec.Chart.ReleaseName
		if release == "" {
			release = registration.Name
		}
		if err := runner.Uninstall(ctx, release, registration.Spec.Chart.Namespace, flags.wait, options.Timeout); err != nil {
			return fmt.Errorf("uninstall runtime after unregistering plugin: %w", err)
		}
		_, err = fmt.Fprintf(output, "Uninstalled: %s\n", identity.String())
		return err
	}
	return fmt.Errorf("plugin registration disappeared")
}

func selectUninstallPlugin(input *bufio.Reader, output io.Writer, choices []pluginChoice, selector string) (pluginChoice, error) {
	if selector != "" {
		return selectPlugin(choices, selector)
	}
	return choosePlugin(input, output, choices)
}

func confirmUninstall(input *bufio.Reader, output io.Writer, identity string) error {
	if _, err := fmt.Fprintf(output, "Continue uninstall %s? [y/N]: ", identity); err != nil {
		return err
	}
	line, err := input.ReadString('\n')
	if err != nil && len(strings.TrimSpace(line)) == 0 {
		return fmt.Errorf("read uninstall confirmation: %w", err)
	}
	answer := strings.ToLower(strings.TrimSpace(line))
	if answer != "y" && answer != "yes" {
		return fmt.Errorf("uninstall cancelled")
	}
	return nil
}

var identifierPattern = regexp.MustCompile(`^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$`)
