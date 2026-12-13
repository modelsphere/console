package plugincli

import (
	"context"
	"fmt"
	"io"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/modelsphere/console/internal/stack"
	"github.com/spf13/cobra"
	"gopkg.in/yaml.v3"
	"k8s.io/client-go/kubernetes"
	sigyaml "sigs.k8s.io/yaml"
)

func preflightCommand(options *Options) *cobra.Command {
	return &cobra.Command{
		Use:   "preflight",
		Short: "Check cluster readiness before installing ModelSphere",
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
			helmVer := ""
			if out, err := runner.helm(cmd.Context(), "version", "--short"); err == nil {
				helmVer = strings.TrimSpace(string(out))
			}
			report, err := stack.RunPreflight(cmd.Context(), client, helmVer)
			if err != nil {
				return err
			}
			if err := report.WriteTable(cmd.OutOrStdout()); err != nil {
				return err
			}
			if report.HasFailures() {
				return fmt.Errorf("preflight checks failed")
			}
			return nil
		},
	}
}

type stackInstallFlags struct {
	profile    string
	mirror     string
	chartRepo  string
	registry   string
	offlineDir string
	namespace  string
	siteFile   string
	bomFile    string
	dryRun     bool
	wait       bool
}

func (f *stackInstallFlags) bind(cmd *cobra.Command, withApplyFlags bool) {
	cmd.Flags().StringVar(&f.profile, "profile", "", "Stack profile: minimal, standard, or full (default: standard)")
	cmd.Flags().StringVar(&f.mirror, "mirror", "", "Mirror preset from BOM: global or cn")
	cmd.Flags().StringVar(&f.chartRepo, "chart-repo", "", "Unified ChartMuseum / Helm chart repository URL for all BOM charts")
	cmd.Flags().StringVar(&f.registry, "registry", "", "Override image registry prefix")
	cmd.Flags().StringVar(&f.offlineDir, "offline", "", "Local air-gapped bundle directory containing charts/*.tgz")
	cmd.Flags().StringVarP(&f.namespace, "namespace", "n", "", "Target namespace (default: modelsphere-system)")
	cmd.Flags().StringVarP(&f.siteFile, "site", "f", "", "External site configuration YAML (StackProfile)")
	cmd.Flags().StringVar(&f.bomFile, "bom", "", "Override Release BOM YAML file")
	if withApplyFlags {
		cmd.Flags().BoolVar(&f.dryRun, "dry-run", false, "Resolve and print the install plan without mutating the cluster")
		cmd.Flags().BoolVar(&f.wait, "wait", true, "Wait for each Helm release to become ready")
	}
}

func resolveStackPlan(f *stackInstallFlags) (*stack.InstallPlan, error) {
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
	return stack.ResolvePlan(bom, stack.PlanOptions{
		Profile:    f.profile,
		Mirror:     f.mirror,
		ChartRepo:  f.chartRepo,
		Registry:   f.registry,
		OfflineDir: f.offlineDir,
		Namespace:  f.namespace,
		Site:       site,
	})
}

func stackInstallCommand(options *Options) *cobra.Command {
	flags := &stackInstallFlags{}
	cmd := &cobra.Command{
		Use:   "install",
		Short: "Install or upgrade the ModelSphere stack by profile and BOM",
		Args:  cobra.NoArgs,
		RunE: func(cmd *cobra.Command, _ []string) error {
			plan, err := resolveStackPlan(flags)
			if err != nil {
				return err
			}
			if flags.dryRun {
				return writeInstallPlan(cmd.OutOrStdout(), plan)
			}
			runner, err := options.runner()
			if err != nil {
				return err
			}
			return executeStackPlan(cmd.Context(), cmd.OutOrStdout(), runner, options, plan, flags.wait)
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
			plan, err := resolveStackPlan(flags)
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
	if _, err := fmt.Fprintf(w, "BOM: %s  Profile: %s  Namespace: %s", plan.BOMVersion, plan.Profile, plan.Namespace); err != nil {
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

func executeStackPlan(ctx context.Context, out io.Writer, runner Runner, options *Options, plan *stack.InstallPlan, wait bool) error {
	if err := writeInstallPlan(out, plan); err != nil {
		return err
	}
	for i, step := range plan.Steps {
		if _, err := fmt.Fprintf(out, "\n[%d/%d] Installing %s (%s %s) in %s...\n", i+1, len(plan.Steps), step.Component.Name, step.ChartRef, step.Version, step.Namespace); err != nil {
			return err
		}
		var valuesFiles []string
		if len(step.Values) > 0 {
			data, err := yaml.Marshal(step.Values)
			if err != nil {
				return fmt.Errorf("encode values for %s: %w", step.Component.Name, err)
			}
			tmpPath, err := writeProtectedValues(data)
			if err != nil {
				return err
			}
			defer os.Remove(tmpPath)
			valuesFiles = append(valuesFiles, tmpPath)
		}
		if err := runner.UpgradeStackChart(ctx, step.ReleaseName, step.ChartRef, step.Repository, step.Version, step.Namespace, valuesFiles, wait, options.Timeout); err != nil {
			return fmt.Errorf("install %s: %w", step.Component.Name, err)
		}
		if step.PluginCR != nil {
			rawCR, err := sigyaml.Marshal(step.PluginCR)
			if err != nil {
				return fmt.Errorf("encode Plugin CR for %s: %w", step.Component.Name, err)
			}
			if err := runner.ApplyManifest(ctx, rawCR); err != nil {
				return fmt.Errorf("register Plugin CR %s: %w", step.PluginCR.Name, err)
			}
		}
	}
	_, err := fmt.Fprintf(out, "\nModelSphere (%s / %s) installed in %s.\n", plan.Profile, plan.BOMVersion, plan.Namespace)
	return err
}
