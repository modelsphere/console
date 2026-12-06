package cluster

import (
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
)

func TestParseClusterServiceHost(t *testing.T) {
	cases := []struct {
		host   string
		svc    string
		ns     string
		wantOK bool
	}{
		{"canary-canaryd.console-system.svc", "canary-canaryd", "console-system", true},
		{"k8s-dashboard.console-system.svc.cluster.local", "k8s-dashboard", "console-system", true},
		{"k8s-dashboard.console-system.svc.cluster.local.", "k8s-dashboard", "console-system", true},
		{"127.0.0.1", "", "", false},
		{"example.com", "", "", false},
		{"a.b.c.d", "", "", false},
		{".console-system.svc", "", "", false},
	}
	for _, tc := range cases {
		svc, ns, ok := ParseClusterServiceHost(tc.host)
		if ok != tc.wantOK || svc != tc.svc || ns != tc.ns {
			t.Errorf("ParseClusterServiceHost(%q) = (%q, %q, %v), want (%q, %q, %v)", tc.host, svc, ns, ok, tc.svc, tc.ns, tc.wantOK)
		}
	}
}

func TestResolveContainerPort(t *testing.T) {
	pod := &corev1.Pod{
		Spec: corev1.PodSpec{
			Containers: []corev1.Container{{
				Name:  "app",
				Ports: []corev1.ContainerPort{{Name: "http", ContainerPort: 8080}},
			}},
		},
	}
	if p, err := resolveContainerPort(pod, intstr.FromString("http")); err != nil || p != 8080 {
		t.Fatalf("named port = (%d, %v), want (8080, nil)", p, err)
	}
	if p, err := resolveContainerPort(pod, intstr.FromInt32(9090)); err != nil || p != 9090 {
		t.Fatalf("numeric port = (%d, %v), want (9090, nil)", p, err)
	}
	if _, err := resolveContainerPort(pod, intstr.FromString("missing")); err == nil {
		t.Fatal("expected error for missing named port")
	}
}
