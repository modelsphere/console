package plugincli

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/modelsphere/console/internal/pluginpackage"
	"github.com/spf13/cobra"
)

func uploadCommand(options *Options) *cobra.Command {
	var chartMuseumURL string
	var force bool
	cmd := &cobra.Command{
		Use:   "upload <chart-or-package>",
		Short: "Validate and upload a ModelSphere or commercial plugin chart (.tgz or dir) to ChartMuseum",
		Args:  cobra.ExactArgs(1),
		RunE: func(cmd *cobra.Command, args []string) error {
			if strings.TrimSpace(chartMuseumURL) == "" {
				return fmt.Errorf("--chartmuseum URL is required (e.g. http://127.0.0.1:8080)")
			}
			artifact, err := pluginpackage.Inspect(args[0])
			if err != nil {
				return err
			}
			archivePath := args[0]
			if artifact.Directory {
				runner, err := options.runner()
				if err != nil {
					return err
				}
				tmpDir, err := os.MkdirTemp("", "modelsphere-plugin-upload-*")
				if err != nil {
					return fmt.Errorf("create upload staging directory: %w", err)
				}
				defer os.RemoveAll(tmpDir)
				if err := runner.Package(cmd.Context(), args[0], tmpDir); err != nil {
					return fmt.Errorf("package plugin Chart before upload: %w", err)
				}
				archivePath = filepath.Join(tmpDir, artifact.Chart.Name+"-"+artifact.Chart.Version+".tgz")
			}
			if err := uploadChartToMuseum(cmd.Context(), chartMuseumURL, archivePath, force, options.Timeout); err != nil {
				return err
			}
			_, err = fmt.Fprintf(cmd.OutOrStdout(), "Uploaded %s/%s %s (Chart %s %s) to %s\n",
				artifact.Manifest.Group, artifact.Manifest.Name, artifact.Manifest.Version,
				artifact.Chart.Name, artifact.Chart.Version, strings.TrimRight(chartMuseumURL, "/"))
			return err
		},
	}
	cmd.Flags().StringVar(&chartMuseumURL, "chartmuseum", os.Getenv("MODELSPHERE_CHARTMUSEUM_URL"), "ChartMuseum base URL (or env MODELSPHERE_CHARTMUSEUM_URL)")
	cmd.Flags().BoolVar(&force, "force", false, "Overwrite an existing chart version in ChartMuseum")
	return cmd
}

func uploadChartToMuseum(ctx context.Context, baseURL, archivePath string, force bool, timeout time.Duration) error {
	parsed, err := url.Parse(strings.TrimSpace(baseURL))
	if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") || parsed.Host == "" {
		return fmt.Errorf("invalid ChartMuseum URL %q", baseURL)
	}
	data, err := os.ReadFile(archivePath)
	if err != nil {
		return fmt.Errorf("read chart archive %s: %w", archivePath, err)
	}
	endpoint := strings.TrimRight(baseURL, "/") + "/api/charts"
	if force {
		endpoint += "?force=true"
	}
	if timeout <= 0 {
		timeout = 2 * time.Minute
	}
	reqCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodPost, endpoint, bytes.NewReader(data))
	if err != nil {
		return fmt.Errorf("build ChartMuseum upload request: %w", err)
	}
	req.Header.Set("Content-Type", "application/gzip")
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		return fmt.Errorf("upload chart to %s: %w", endpoint, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("ChartMuseum rejected upload (%d): %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}
