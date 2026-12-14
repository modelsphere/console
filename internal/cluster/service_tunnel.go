package cluster

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/tools/portforward"
	"k8s.io/client-go/transport/spdy"
)

type serviceTunnel struct {
	localAddr string
	stopCh    chan struct{}
	doneCh    chan struct{}
}

func (t *serviceTunnel) alive() bool {
	select {
	case <-t.doneCh:
		return false
	default:
		return true
	}
}

// ParseClusterServiceHost extracts (service, namespace) from cluster-internal
// DNS hosts like "<svc>.<ns>.svc" or "<svc>.<ns>.svc.cluster.local".
func ParseClusterServiceHost(host string) (service, namespace string, ok bool) {
	trimmed := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(host)), ".")
	parts := strings.Split(trimmed, ".")
	switch len(parts) {
	case 3:
		if parts[2] != "svc" {
			return "", "", false
		}
	case 5:
		if parts[2] != "svc" || parts[3] != "cluster" || parts[4] != "local" {
			return "", "", false
		}
	default:
		return "", "", false
	}
	if parts[0] == "" || parts[1] == "" {
		return "", "", false
	}
	return parts[0], parts[1], true
}

// DialClusterService dials a cluster-internal Kubernetes Service from outside
// the cluster using an on-demand SPDY port-forward tunnel to a backing Ready Pod.
// Unlike kube-apiserver's HTTP /proxy subresource, a TCP port-forward preserves
// all request headers (Authorization, X-Remote-User/Group), SSE, and WebSockets.
func (k *Kube) DialClusterService(ctx context.Context, namespace, service string, port int32) (net.Conn, error) {
	if k.typed == nil || k.cfg == nil {
		return nil, fmt.Errorf("cluster port-forward requires a Kubernetes REST config")
	}
	addr, err := k.ensureServiceTunnel(ctx, namespace, service, port)
	if err != nil {
		return nil, err
	}
	dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", addr)
	if err == nil {
		return conn, nil
	}
	// Evict stale tunnel once and retry.
	k.dropServiceTunnel(tunnelKey(namespace, service, port))
	addr, err = k.ensureServiceTunnel(ctx, namespace, service, port)
	if err != nil {
		return nil, err
	}
	return dialer.DialContext(ctx, "tcp", addr)
}

func tunnelKey(namespace, service string, port int32) string {
	return fmt.Sprintf("%s/%s:%d", namespace, service, port)
}

func (k *Kube) dropServiceTunnel(key string) {
	k.tunnelsMu.Lock()
	defer k.tunnelsMu.Unlock()
	if existing, ok := k.tunnels[key]; ok {
		select {
		case <-existing.stopCh:
		default:
			close(existing.stopCh)
		}
		delete(k.tunnels, key)
	}
}

func (k *Kube) ensureServiceTunnel(ctx context.Context, namespace, service string, port int32) (string, error) {
	key := tunnelKey(namespace, service, port)
	k.tunnelsMu.Lock()
	if existing, ok := k.tunnels[key]; ok && existing.alive() {
		addr := existing.localAddr
		k.tunnelsMu.Unlock()
		return addr, nil
	}
	k.tunnelsMu.Unlock()

	podName, targetPort, err := k.resolveServiceTarget(ctx, namespace, service, port)
	if err != nil {
		return "", err
	}

	tunnel, err := k.openPodTunnel(ctx, namespace, podName, targetPort)
	if err != nil {
		return "", err
	}
	localAddr, stopCh := tunnel.localAddr, tunnel.stopCh

	k.tunnelsMu.Lock()
	if k.tunnels == nil {
		k.tunnels = map[string]*serviceTunnel{}
	}
	if existing, ok := k.tunnels[key]; ok && existing.alive() {
		// Another goroutine won the race; close our extra tunnel and reuse theirs.
		addr := existing.localAddr
		k.tunnelsMu.Unlock()
		close(stopCh)
		return addr, nil
	}
	k.tunnels[key] = tunnel
	k.tunnelsMu.Unlock()
	go func() {
		<-tunnel.doneCh
		k.tunnelsMu.Lock()
		defer k.tunnelsMu.Unlock()
		if k.tunnels[key] == tunnel {
			delete(k.tunnels, key)
		}
	}()
	return localAddr, nil
}

func (k *Kube) openPodTunnel(ctx context.Context, namespace, podName string, targetPort int32) (*serviceTunnel, error) {
	key := tunnelKey(namespace, podName, targetPort)
	reqURL := k.typed.CoreV1().RESTClient().Post().
		Resource("pods").
		Namespace(namespace).
		Name(podName).
		SubResource("portforward").
		URL()

	transport, upgrader, err := spdy.RoundTripperFor(k.cfg)
	if err != nil {
		return nil, fmt.Errorf("create spdy transport: %w", err)
	}
	dialer := spdy.NewDialer(upgrader, &http.Client{Transport: transport}, http.MethodPost, reqURL)

	stopCh := make(chan struct{})
	readyCh := make(chan struct{})
	doneCh := make(chan struct{})
	errCh := make(chan error, 1)

	fw, err := portforward.NewOnAddresses(dialer, []string{"127.0.0.1"}, []string{fmt.Sprintf("0:%d", targetPort)}, stopCh, readyCh, io.Discard, io.Discard)
	if err != nil {
		return nil, fmt.Errorf("create port-forwarder for %s: %w", key, err)
	}

	go func() {
		defer close(doneCh)
		errCh <- fw.ForwardPorts()
	}()

	select {
	case <-readyCh:
	case err := <-errCh:
		return nil, fmt.Errorf("port-forward %s (%s:%d): %w", key, podName, targetPort, err)
	case <-ctx.Done():
		close(stopCh)
		return nil, ctx.Err()
	}

	ports, err := fw.GetPorts()
	if err != nil || len(ports) == 0 {
		close(stopCh)
		return nil, fmt.Errorf("read forwarded port for %s: %w", key, err)
	}
	localAddr := fmt.Sprintf("127.0.0.1:%d", ports[0].Local)
	return &serviceTunnel{localAddr: localAddr, stopCh: stopCh, doneCh: doneCh}, nil
}

// ReadGatewayConfigDump reaches Envoy's loopback-only admin port on one named Pod.
// Neither the admin path nor port can be supplied by an API caller.
func (k *Kube) ReadGatewayConfigDump(ctx context.Context, namespace, pod string) ([]byte, error) {
	if k.cfg == nil || k.typed == nil {
		return nil, fmt.Errorf("gateway verifier needs a Kubernetes REST config")
	}
	tunnel, err := k.openPodTunnel(ctx, namespace, pod, 15000)
	if err != nil {
		return nil, err
	}
	defer close(tunnel.stopCh)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+tunnel.localAddr+"/config_dump", nil)
	if err != nil {
		return nil, err
	}
	client := &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Envoy returned HTTP %d", res.StatusCode)
	}
	const limit = 32 << 20
	body, err := io.ReadAll(io.LimitReader(res.Body, limit+1))
	if len(body) > limit {
		return nil, fmt.Errorf("Envoy configuration exceeds verifier limit")
	}
	return body, err
}

func (k *Kube) resolveServiceTarget(ctx context.Context, namespace, service string, port int32) (string, int32, error) {
	svc, err := k.typed.CoreV1().Services(namespace).Get(ctx, service, metav1.GetOptions{})
	if err != nil {
		return "", 0, fmt.Errorf("get service %s/%s: %w", namespace, service, err)
	}
	if len(svc.Spec.Selector) == 0 {
		return "", 0, fmt.Errorf("service %s/%s has no pod selector", namespace, service)
	}
	var targetPort intstr.IntOrString
	matchedPort := false
	for _, p := range svc.Spec.Ports {
		if p.Port == port {
			targetPort = p.TargetPort
			if targetPort.Type == intstr.Int && targetPort.IntVal == 0 {
				targetPort = intstr.FromInt32(p.Port)
			}
			matchedPort = true
			break
		}
	}
	if !matchedPort {
		targetPort = intstr.FromInt32(port)
	}

	pods, err := k.typed.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{
		LabelSelector: labels.SelectorFromSet(svc.Spec.Selector).String(),
	})
	if err != nil {
		return "", 0, fmt.Errorf("list pods for %s/%s: %w", namespace, service, err)
	}
	pod := pickPod(pods.Items)
	if pod == nil {
		return "", 0, fmt.Errorf("no running pod found for service %s/%s", namespace, service)
	}
	resolvedPort, err := resolveContainerPort(pod, targetPort)
	if err != nil {
		return "", 0, err
	}
	return pod.Name, resolvedPort, nil
}

func pickPod(pods []corev1.Pod) *corev1.Pod {
	var fallback *corev1.Pod
	for i := range pods {
		p := &pods[i]
		if p.Status.Phase != corev1.PodRunning || !p.DeletionTimestamp.IsZero() {
			continue
		}
		for _, cond := range p.Status.Conditions {
			if cond.Type == corev1.PodReady && cond.Status == corev1.ConditionTrue {
				return p
			}
		}
		if fallback == nil {
			fallback = p
		}
	}
	return fallback
}

func resolveContainerPort(pod *corev1.Pod, target intstr.IntOrString) (int32, error) {
	if target.Type == intstr.Int && target.IntVal > 0 {
		return target.IntVal, nil
	}
	name := target.StrVal
	for _, c := range pod.Spec.Containers {
		for _, cp := range c.Ports {
			if cp.Name == name && cp.ContainerPort > 0 {
				return cp.ContainerPort, nil
			}
		}
	}
	return 0, fmt.Errorf("named port %q not found on pod %s/%s", name, pod.Namespace, pod.Name)
}
