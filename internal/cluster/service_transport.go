package cluster

import (
	"context"
	"crypto/tls"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"time"
)

// NewServiceTransport tunnels cluster Service requests when using a local kubeconfig.
func NewServiceTransport(kube *Kube, tlsConfig *tls.Config) http.RoundTripper {
	if kube == nil || kube.InCluster() || kube.RESTConfig() == nil {
		if tlsConfig == nil {
			return http.DefaultTransport
		}
		return newServiceTransport(tlsConfig, nil)
	}
	return newServiceTransport(tlsConfig, kube.DialClusterService)
}

type serviceTransport struct {
	external *http.Transport
	service  *http.Transport
}

func newServiceTransport(tlsConfig *tls.Config, dialService func(context.Context, string, string, int32) (net.Conn, error)) http.RoundTripper {
	external := newHTTPTransport(tlsConfig)
	if dialService == nil {
		return external
	}
	service := newHTTPTransport(tlsConfig)
	service.Proxy = nil
	service.ForceAttemptHTTP2 = false
	service.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		host, portText, err := net.SplitHostPort(addr)
		if err != nil {
			return nil, err
		}
		port, err := strconv.Atoi(portText)
		if err != nil || port < 1 || port > 65535 {
			return nil, fmt.Errorf("invalid service port %q", portText)
		}
		name, namespace, ok := ParseClusterServiceHost(host)
		if !ok {
			return nil, fmt.Errorf("invalid cluster service host %q", host)
		}
		return dialService(ctx, namespace, name, int32(port))
	}
	return &serviceTransport{external: external, service: service}
}

func newHTTPTransport(tlsConfig *tls.Config) *http.Transport {
	dialer := &net.Dialer{Timeout: 30 * time.Second, KeepAlive: 30 * time.Second}
	external := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          100,
		MaxIdleConnsPerHost:   100,
		IdleConnTimeout:       90 * time.Second,
		TLSHandshakeTimeout:   10 * time.Second,
		ExpectContinueTimeout: time.Second,
	}
	if tlsConfig != nil {
		external.TLSClientConfig = tlsConfig.Clone()
	}
	return external
}

func (t *serviceTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if _, _, ok := ParseClusterServiceHost(req.URL.Hostname()); ok {
		return t.service.RoundTrip(req)
	}
	return t.external.RoundTrip(req)
}

func (t *serviceTransport) CloseIdleConnections() {
	t.external.CloseIdleConnections()
	t.service.CloseIdleConnections()
}
