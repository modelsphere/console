package server

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httputil"
	"net/url"
	"path"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/modelsphere/console/internal/cluster"
	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/pluginregistry"
)

type transportPool struct {
	mu    sync.RWMutex
	cache map[string]http.RoundTripper
}

func (p *transportPool) get(upstream iam.ReverseProxyUpstream, kube *cluster.Kube) (http.RoundTripper, error) {
	svc, ns, isClusterSvc := cluster.ParseClusterServiceHost(upstream.Host)
	useTunnel := isClusterSvc && kube != nil && !kube.InCluster() && kube.RESTConfig() != nil

	if !useTunnel && !upstream.InsecureSkipVerify && upstream.CABundle == "" {
		return http.DefaultTransport, nil
	}
	key := fmt.Sprintf("%t:%s/%s:%d:%t:%s", useTunnel, ns, svc, upstream.Port, upstream.InsecureSkipVerify, upstream.CABundle)
	p.mu.RLock()
	if rt, ok := p.cache[key]; ok {
		p.mu.RUnlock()
		return rt, nil
	}
	p.mu.RUnlock()

	var tlsCfg *tls.Config
	if upstream.InsecureSkipVerify || upstream.CABundle != "" {
		tlsCfg = &tls.Config{
			MinVersion:         tls.VersionTLS12,
			InsecureSkipVerify: upstream.InsecureSkipVerify, //nolint:gosec // explicitly declared by admin ReverseProxy CR
		}
		if upstream.CABundle != "" {
			pemBytes, err := base64.StdEncoding.DecodeString(upstream.CABundle)
			if err != nil {
				return nil, fmt.Errorf("decode caBundle: %w", err)
			}
			pool := x509.NewCertPool()
			if !pool.AppendCertsFromPEM(pemBytes) {
				return nil, fmt.Errorf("caBundle contains no valid PEM certificates")
			}
			tlsCfg.RootCAs = pool
		}
	}

	rt := &http.Transport{
		Proxy: http.ProxyFromEnvironment,
		DialContext: (&net.Dialer{
			Timeout:   30 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		ForceAttemptHTTP2:     !useTunnel,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: 1 * time.Second,
		TLSClientConfig:       tlsCfg,
	}
	if useTunnel {
		// Dial directly into the cluster Service through K8s SPDY port-forward
		// without routing 127.0.0.1 through HTTP_PROXY.
		rt.Proxy = nil
		targetPort := upstream.Port
		rt.DialContext = func(ctx context.Context, _, _ string) (net.Conn, error) {
			return kube.DialClusterService(ctx, ns, svc, targetPort)
		}
	}
	p.mu.Lock()
	if p.cache == nil {
		p.cache = map[string]http.RoundTripper{}
	}
	p.cache[key] = rt
	p.mu.Unlock()
	return rt, nil
}

func matchReverseProxy(matcher iam.ReverseProxyMatcher, r *http.Request) bool {
	if matcher.Method != "" && matcher.Method != "*" && matcher.Method != r.Method {
		return false
	}
	if matcher.Path == r.URL.Path {
		return true
	}
	if strings.HasSuffix(matcher.Path, "*") {
		prefix := strings.TrimRight(matcher.Path, "*")
		return strings.HasPrefix(r.URL.Path, prefix)
	}
	return false
}

// isCanonicalSkipAuthPath prevents path-traversal or encoded-separator bypasses
// on unauthenticated ReverseProxy routes, matching Global's skip-auth filter.
func isCanonicalSkipAuthPath(r *http.Request) bool {
	raw := r.URL.EscapedPath()
	lower := strings.ToLower(raw)
	if strings.Contains(lower, "%2f") || strings.Contains(lower, "%5c") || strings.Contains(lower, "%2e") || strings.Contains(raw, "\\") || strings.Contains(raw, "//") {
		return false
	}
	cleaned := path.Clean(r.URL.Path)
	if r.URL.Path != "/" && strings.HasSuffix(r.URL.Path, "/") {
		cleaned += "/"
	}
	return cleaned == r.URL.Path
}

func isUpgradeRequest(r *http.Request) bool {
	for _, v := range r.Header.Values("Connection") {
		for _, token := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "upgrade") {
				return r.Header.Get("Upgrade") != ""
			}
		}
	}
	return false
}

func (s *Server) servePluginRoute(w http.ResponseWriter, r *http.Request, name string, route pluginregistry.Route) {
	if route.Status.State != "" && route.Status.State != iam.ReverseProxyStateAvailable {
		writeError(w, http.StatusServiceUnavailable, fmt.Sprintf("reverse proxy %s is not available", route.Name))
		return
	}
	directives := route.Spec.Directives
	if directives.SkipAuthentication && directives.AuthProxy {
		writeError(w, http.StatusInternalServerError, fmt.Sprintf("reverse proxy %s cannot enable both skipAuthentication and authProxy", route.Name))
		return
	}
	upstream := route.Spec.Upstream
	target, err := url.Parse(upstream.RawURL())
	if err != nil {
		s.log.Error("invalid plugin upstream", "plugin", name, "error", err)
		writeError(w, http.StatusBadGateway, "invalid plugin upstream")
		return
	}
	rt, err := s.proxyTransports.get(upstream, s.kube)
	if err != nil {
		s.log.Error("invalid plugin upstream TLS", "plugin", name, "error", err)
		writeError(w, http.StatusBadGateway, "invalid plugin upstream")
		return
	}

	upgrade := isUpgradeRequest(r)
	type compiledRule struct {
		re *regexp.Regexp
		to string
	}
	var replaceRules []compiledRule
	if !upgrade {
		for _, rule := range directives.Replace {
			if rule.From == "" {
				continue
			}
			if re, compileErr := regexp.Compile(rule.From); compileErr == nil {
				replaceRules = append(replaceRules, compiledRule{re: re, to: rule.To})
			}
		}
	}
	hasReplace := len(replaceRules) > 0

	rp := &httputil.ReverseProxy{
		Transport:     rt,
		FlushInterval: -1,
		Rewrite: func(pr *httputil.ProxyRequest) {
			outPath := pr.In.URL.Path
			if directives.StripPathPrefix != "" {
				outPath = strings.TrimPrefix(outPath, directives.StripPathPrefix)
			}
			if directives.StripPathSuffix != "" {
				outPath = strings.TrimSuffix(outPath, directives.StripPathSuffix)
			}
			for _, rule := range directives.Rewrite {
				if re, compileErr := regexp.Compile(rule.From); compileErr == nil && re.MatchString(outPath) {
					outPath = re.ReplaceAllString(outPath, rule.To)
				}
			}
			if outPath == "" {
				outPath = "/"
			} else if !strings.HasPrefix(outPath, "/") {
				outPath = "/" + outPath
			}

			outQuery := pr.In.URL.RawQuery
			for _, rule := range replaceRules {
				if rule.re.MatchString(outQuery) {
					outQuery = rule.re.ReplaceAllString(outQuery, rule.to)
				}
			}

			pr.SetURL(target)
			pr.Out.URL.Path = outPath
			pr.Out.URL.RawPath = ""
			pr.Out.URL.RawQuery = outQuery
			pr.SetXForwarded()

			if directives.Method != "" {
				pr.Out.Method = directives.Method
			}

			stripRemoteHeaders(pr.Out.Header)
			pr.Out.Header.Del("Cookie")

			if directives.SkipAuthentication {
				pr.Out.Header.Del("Authorization")
			} else {
				if directives.AuthProxy {
					if id := identityFrom(pr.In.Context()); id != nil {
						pr.Out.Header.Set("X-Remote-User", id.Name)
						for _, g := range id.Groups {
							pr.Out.Header.Add("X-Remote-Group", g)
						}
					}
				}
				if tok := bearerToken(pr.In); tok != "" {
					pr.Out.Header.Set("Authorization", "Bearer "+tok)
				}
			}

			for _, headerDirective := range directives.HeaderUp {
				applyHeaderDirective(pr.Out.Header, headerDirective)
			}
			if hasReplace {
				pr.Out.Header.Set("Accept-Encoding", "identity")
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			for _, headerDirective := range directives.HeaderDown {
				applyHeaderDirective(resp.Header, headerDirective)
			}
			if !hasReplace || !shouldRewriteBody(resp.Header.Get("Content-Type")) {
				return nil
			}
			body, readErr := io.ReadAll(resp.Body)
			if readErr != nil {
				return readErr
			}
			_ = resp.Body.Close()
			for _, rule := range replaceRules {
				body = rule.re.ReplaceAll(body, []byte(rule.to))
			}
			resp.Body = io.NopCloser(bytes.NewReader(body))
			resp.ContentLength = int64(len(body))
			resp.Header.Set("Content-Length", strconv.Itoa(len(body)))
			resp.Header.Del("Content-Encoding")
			return nil
		},
		ErrorHandler: func(rw http.ResponseWriter, req *http.Request, proxyErr error) {
			s.log.Warn("plugin upstream unreachable", "plugin", name, "path", req.URL.Path, "error", proxyErr)
			writeError(rw, http.StatusBadGateway, "backend "+name+" unreachable")
		},
	}
	rp.ServeHTTP(w, r)
}

func stripRemoteHeaders(h http.Header) {
	for k := range h {
		if strings.HasPrefix(http.CanonicalHeaderKey(k), "X-Remote-") {
			h.Del(k)
		}
	}
}

func applyHeaderDirective(header http.Header, directive string) {
	switch {
	case strings.HasPrefix(directive, "-"):
		key := strings.TrimPrefix(directive, "-")
		if strings.HasSuffix(key, "*") {
			prefix := strings.ToLower(strings.TrimSuffix(key, "*"))
			for name := range header {
				if strings.HasPrefix(strings.ToLower(name), prefix) {
					header.Del(name)
				}
			}
		} else {
			header.Del(key)
		}
	case strings.HasPrefix(directive, "+"):
		addOrSetHeader(header, strings.TrimPrefix(directive, "+"), false)
	default:
		addOrSetHeader(header, directive, true)
	}
}

func addOrSetHeader(header http.Header, spec string, replace bool) {
	parts := strings.SplitN(spec, " ", 2)
	if len(parts) != 2 {
		return
	}
	key, val := parts[0], parts[1]
	if strings.HasPrefix(val, "\"") && strings.HasSuffix(val, "\"") {
		val = strings.Trim(val, "\"")
	}
	if replace {
		header.Set(key, val)
	} else {
		header.Add(key, val)
	}
}

func shouldRewriteBody(contentType string) bool {
	ct := strings.ToLower(contentType)
	if i := strings.IndexByte(ct, ';'); i >= 0 {
		ct = ct[:i]
	}
	ct = strings.TrimSpace(ct)
	if ct == "" || ct == "text/event-stream" {
		return false
	}
	if strings.HasPrefix(ct, "text/") {
		return true
	}
	switch ct {
	case "application/javascript",
		"application/x-javascript",
		"application/ecmascript",
		"application/json",
		"application/xml",
		"application/xhtml+xml",
		"application/manifest+json",
		"image/svg+xml":
		return true
	}
	return false
}
