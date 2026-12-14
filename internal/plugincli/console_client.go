package plugincli

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/stackops"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
	"k8s.io/client-go/rest"
)

// consoleClient is a thin HTTP client for Console's platform management API.
// It talks either directly to --console-url or through the Kubernetes APIServer
// Service Proxy (no port-forward required).
type consoleClient struct {
	httpClient      *http.Client
	baseURL         string
	token           string
	viaServiceProxy bool
}

func newConsoleClient(ctx context.Context, options *Options, namespace, serviceName string) (*consoleClient, error) {
	if strings.TrimSpace(options.ConsoleURL) != "" {
		return &consoleClient{
			httpClient:      &http.Client{Timeout: options.Timeout},
			baseURL:         strings.TrimRight(strings.TrimSpace(options.ConsoleURL), "/"),
			token:           strings.TrimSpace(options.Token),
			viaServiceProxy: false,
		}, nil
	}

	runner, err := options.runner()
	if err != nil {
		return nil, err
	}
	cfg, err := runner.clientConfig()
	if err != nil {
		return nil, err
	}
	client, err := kubernetes.NewForConfig(cfg)
	if err != nil {
		return nil, fmt.Errorf("create Kubernetes client: %w", err)
	}
	if namespace == "" {
		namespace = "modelsphere-system"
	}
	if serviceName == "" {
		serviceName = "console-console"
	}

	httpClient, err := rest.HTTPClientFor(cfg)
	if err != nil {
		return nil, fmt.Errorf("create Kubernetes HTTP client: %w", err)
	}
	httpClient.Timeout = options.Timeout

	token := strings.TrimSpace(options.Token)
	if token == "" {
		sec, err := client.CoreV1().Secrets(namespace).Get(ctx, serviceName, metav1.GetOptions{})
		if err != nil {
			return nil, fmt.Errorf("read Console signing Secret %s/%s: %w", namespace, serviceName, err)
		}
		jwtSecret := strings.TrimSpace(string(sec.Data["jwtSecret"]))
		if jwtSecret == "" {
			return nil, fmt.Errorf("Secret %s/%s missing jwtSecret", namespace, serviceName)
		}
		signer := iam.NewSigner("https://console.modelsphere.local", jwtSecret, 15*time.Minute)
		minted, err := signer.Mint(&iam.User{
			ObjectMeta: metav1.ObjectMeta{Name: "system:modelsphere-cli"},
			Spec:       iam.UserSpec{Groups: []string{"system:masters"}},
		})
		if err != nil {
			return nil, fmt.Errorf("mint CLI admin token: %w", err)
		}
		token = minted.AccessToken
	}

	proxyBase := fmt.Sprintf("%s/api/v1/namespaces/%s/services/http:%s:8080/proxy",
		strings.TrimRight(cfg.Host, "/"), url.PathEscape(namespace), url.PathEscape(serviceName))
	return &consoleClient{
		httpClient:      httpClient,
		baseURL:         proxyBase,
		token:           token,
		viaServiceProxy: true,
	}, nil
}

func (c *consoleClient) applyAuth(req *http.Request) {
	if c.token == "" {
		return
	}
	if c.viaServiceProxy {
		// Leave Authorization untouched so Kubernetes bearer/exec credentials in rest.HTTPClientFor stay intact.
		req.AddCookie(&http.Cookie{Name: "token", Value: c.token})
		return
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
}

func (c *consoleClient) WaitReady(ctx context.Context, timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, c.baseURL+"/readyz", nil)
		if err == nil {
			resp, err := c.httpClient.Do(req)
			if err == nil {
				_ = resp.Body.Close()
				if resp.StatusCode == http.StatusOK {
					return nil
				}
			}
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(1 * time.Second):
		}
	}
	return fmt.Errorf("timed out waiting for Console API at %s/readyz", c.baseURL)
}

func (c *consoleClient) StartStackInstall(ctx context.Context, req stackops.InstallRequest) (stackops.JobStatus, error) {
	var out stackops.JobStatus
	err := c.doJSON(ctx, http.MethodPost, "/oapis/console.modelsphere.dev/v1alpha1/stack/install", req, &out)
	return out, err
}

func (c *consoleClient) GetStackStatus(ctx context.Context) (stackops.StackStatus, error) {
	var out stackops.StackStatus
	err := c.doJSON(ctx, http.MethodGet, "/oapis/console.modelsphere.dev/v1alpha1/stack/status", nil, &out)
	return out, err
}

func (c *consoleClient) UploadChart(ctx context.Context, data []byte, force bool) (stackops.UploadResult, error) {
	path := "/oapis/console.modelsphere.dev/v1alpha1/plugins/upload"
	if force {
		path += "?force=true"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.baseURL+path, bytes.NewReader(data))
	if err != nil {
		return stackops.UploadResult{}, err
	}
	req.Header.Set("Content-Type", "application/gzip")
	c.applyAuth(req)
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return stackops.UploadResult{}, err
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return stackops.UploadResult{}, parseConsoleAPIError(resp.StatusCode, body)
	}
	var out stackops.UploadResult
	if err := json.Unmarshal(body, &out); err != nil {
		return stackops.UploadResult{}, fmt.Errorf("decode upload response: %w", err)
	}
	return out, nil
}

func (c *consoleClient) InstallPluginArchive(ctx context.Context, archive []byte, releaseName, namespace string, values map[string]any, register, skipCompat bool) (stackops.PluginInstallResult, error) {
	req := stackops.PluginInstallRequest{
		ArchiveBase64:   base64.StdEncoding.EncodeToString(archive),
		ReleaseName:     releaseName,
		Namespace:       namespace,
		Values:          values,
		Register:        register,
		SkipCompatCheck: skipCompat,
	}
	var out stackops.PluginInstallResult
	err := c.doJSON(ctx, http.MethodPost, "/oapis/console.modelsphere.dev/v1alpha1/plugins/install", req, &out)
	return out, err
}

func (c *consoleClient) doJSON(ctx context.Context, method, path string, in, out any) error {
	var body io.Reader
	if in != nil {
		raw, err := json.Marshal(in)
		if err != nil {
			return err
		}
		body = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, body)
	if err != nil {
		return err
	}
	if in != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	c.applyAuth(req)
	resp, err := c.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	rawResp, _ := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return parseConsoleAPIError(resp.StatusCode, rawResp)
	}
	if out != nil && len(rawResp) > 0 {
		if err := json.Unmarshal(rawResp, out); err != nil {
			return fmt.Errorf("decode Console API response (%s %s): %w", method, path, err)
		}
	}
	return nil
}

func parseConsoleAPIError(status int, body []byte) error {
	var envelope struct {
		Error string `json:"error"`
	}
	if json.Unmarshal(body, &envelope) == nil && envelope.Error != "" {
		return fmt.Errorf("Console API (%d): %s", status, envelope.Error)
	}
	text := strings.TrimSpace(string(body))
	if text == "" {
		return fmt.Errorf("Console API returned HTTP %d", status)
	}
	return fmt.Errorf("Console API (%d): %s", status, text)
}
