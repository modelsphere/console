package cluster

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"reflect"
	"strings"
	"testing"
	"time"

	"k8s.io/client-go/rest"
)

func TestNewServiceTransportDefaults(t *testing.T) {
	for name, kube := range map[string]*Kube{
		"nil":        nil,
		"in cluster": {cfg: &rest.Config{}, inCluster: true},
		"no config":  {},
	} {
		t.Run(name, func(t *testing.T) {
			if got := NewServiceTransport(kube, nil); got != http.DefaultTransport {
				t.Fatalf("transport = %T, want exact http.DefaultTransport", got)
			}
		})
	}
	transport, ok := NewServiceTransport(&Kube{cfg: &rest.Config{}}, nil).(*serviceTransport)
	if !ok {
		t.Fatal("local kubeconfig did not select service routing")
	}
	defer transport.CloseIdleConnections()
	for _, route := range []*http.Transport{transport.external, transport.service} {
		if route.MaxIdleConns != 100 || route.MaxIdleConnsPerHost != 100 || route.IdleConnTimeout != 90*time.Second || route.TLSHandshakeTimeout != 10*time.Second || route.ExpectContinueTimeout != time.Second {
			t.Fatalf("unexpected connection pool settings: %+v", route)
		}
	}
}

func TestServiceTransportTLSRoutes(t *testing.T) {
	server := httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprintf(w, "%s %s", r.Proto, r.Host)
	}))
	server.EnableHTTP2 = true
	server.StartTLS()
	defer server.Close()
	roots := x509.NewCertPool()
	roots.AddCert(server.Certificate())
	tlsConfig := &tls.Config{RootCAs: roots, ServerName: "example.com", MinVersion: tls.VersionTLS12}
	original := tlsConfig.Clone()
	dials := make(chan string, 8)
	transport := newServiceTransport(tlsConfig, func(ctx context.Context, namespace, service string, port int32) (net.Conn, error) {
		dials <- fmt.Sprintf("%s/%s:%d", namespace, service, port)
		return (&net.Dialer{}).DialContext(ctx, "tcp", server.Listener.Addr().String())
	})
	client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
	defer client.CloseIdleConnections()
	for _, tc := range []struct {
		url      string
		body     string
		wantDial string
	}{
		{"https://model.team.svc", "HTTP/1.1 model.team.svc", "team/model:443"},
		{"https://model.team.svc.cluster.local:8443", "HTTP/1.1 model.team.svc.cluster.local:8443", "team/model:8443"},
		{server.URL, "HTTP/2.0 " + server.Listener.Addr().String(), ""},
	} {
		t.Run(tc.url, func(t *testing.T) {
			resp, err := client.Get(tc.url)
			if err != nil {
				t.Fatal(err)
			}
			body, err := io.ReadAll(resp.Body)
			resp.Body.Close()
			if err != nil || string(body) != tc.body {
				t.Fatalf("body = %q, %v; want %q", body, err, tc.body)
			}
			if tc.wantDial != "" {
				select {
				case got := <-dials:
					if got != tc.wantDial {
						t.Fatalf("service dial = %q, want %q", got, tc.wantDial)
					}
				default:
					t.Fatal("request did not use service dial")
				}
			} else if len(dials) != 0 {
				t.Fatal("external request used service dial")
			}
		})
	}
	for name, kube := range map[string]*Kube{"nil": nil, "in cluster": {inCluster: true, cfg: &rest.Config{}}, "no config": {}} {
		t.Run("custom TLS "+name, func(t *testing.T) {
			client := &http.Client{Transport: NewServiceTransport(kube, tlsConfig), Timeout: 5 * time.Second}
			defer client.CloseIdleConnections()
			resp, err := client.Get(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			defer resp.Body.Close()
			if resp.ProtoMajor != 2 {
				t.Fatalf("protocol = %s, want HTTP/2", resp.Proto)
			}
		})
	}
	if !reflect.DeepEqual(tlsConfig, original) {
		t.Fatal("transport mutated caller TLS configuration")
	}
}

func TestServiceTransportProxy(t *testing.T) {
	// ProxyFromEnvironment caches process environment, so use a fresh test process.
	if os.Getenv("CONSOLE_SERVICE_PROXY_TEST") != "1" {
		cmd := exec.Command(os.Args[0], "-test.run=^TestServiceTransportProxy$", "-test.v")
		cmd.Env = append(os.Environ(), "CONSOLE_SERVICE_PROXY_TEST=1")
		if output, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("proxy subprocess: %v\n%s", err, output)
		}
		return
	}
	proxyCalls := make(chan string, 8)
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		proxyCalls <- r.URL.String()
		fmt.Fprint(w, "proxy")
	}))
	defer proxy.Close()
	t.Setenv("HTTP_PROXY", proxy.URL)
	t.Setenv("HTTPS_PROXY", proxy.URL)
	t.Setenv("NO_PROXY", "")
	t.Setenv("http_proxy", "")
	t.Setenv("https_proxy", "")
	t.Setenv("no_proxy", "")
	t.Setenv("REQUEST_METHOD", "")
	service := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, "service")
	}))
	defer service.Close()
	var dialCalls int
	transport := newServiceTransport(nil, func(ctx context.Context, namespace, name string, port int32) (net.Conn, error) {
		dialCalls++
		if namespace != "team" || name != "model" || port != 80 {
			t.Errorf("unexpected service dial %s/%s:%d", namespace, name, port)
		}
		return (&net.Dialer{}).DialContext(ctx, "tcp", service.Listener.Addr().String())
	})
	client := &http.Client{Transport: transport, Timeout: 5 * time.Second}
	defer client.CloseIdleConnections()
	for _, host := range []string{"model.team.svc", "model.team.svc.cluster.local", "example.invalid", "model.team.svc.example.com", "model.team.svc.cluster.local.example.com"} {
		resp, err := client.Get("http://" + host + "/path")
		if err != nil {
			t.Fatal(err)
		}
		body, err := io.ReadAll(resp.Body)
		resp.Body.Close()
		want := "proxy"
		if host == "model.team.svc" || host == "model.team.svc.cluster.local" {
			want = "service"
		}
		if err != nil || string(body) != want {
			t.Fatalf("%s body = %q, %v; want %q", host, body, err, want)
		}
		if want == "proxy" {
			select {
			case got := <-proxyCalls:
				if got != "http://"+host+"/path" {
					t.Fatalf("proxy URL = %q", got)
				}
			default:
				t.Fatalf("%s did not reach environment proxy", host)
			}
		} else if len(proxyCalls) != 0 {
			t.Fatalf("%s reached proxy", host)
		}
	}
	if dialCalls != 2 {
		t.Fatalf("service dial count = %d, want 2", dialCalls)
	}
	for _, port := range []string{"0", "65536", "9999999999999999999999"} {
		resp, err := client.Get("http://model.team.svc:" + port)
		if resp != nil {
			resp.Body.Close()
		}
		if err == nil || !strings.Contains(err.Error(), "invalid service port") {
			t.Fatalf("port %s: want invalid service port, got %v", port, err)
		}
	}
	if dialCalls != 2 {
		t.Fatal("invalid port reached service dial")
	}
}
