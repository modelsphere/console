package server

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strconv"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	k8stesting "k8s.io/client-go/testing"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/pluginregistry"
)

func TestConsoleAuthErrorHeaderAndUserLookupSemantics(t *testing.T) {
	srv := testServer(t)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set(consoleAuthErrorHeader, consoleAuthErrorUnauthenticated)
		writeError(w, http.StatusUnauthorized, "upstream rejected key")
	}))
	defer upstream.Close()
	target, err := url.Parse(upstream.URL)
	if err != nil {
		t.Fatal(err)
	}
	host, portText, err := net.SplitHostPort(target.Host)
	if err != nil {
		t.Fatal(err)
	}
	port, err := strconv.Atoi(portText)
	if err != nil {
		t.Fatal(err)
	}
	srv.SetPluginRegistry(&staticPluginRegistry{
		ready: true,
		standalone: []pluginregistry.Route{{
			ObjectMeta: metav1.ObjectMeta{
				Name:      "modelsphere-console-swiss",
				Namespace: "console-system",
				Labels:    map[string]string{reverseProxyBackendLabel: "swiss"},
			},
			Spec: iam.ReverseProxySpec{
				Matcher:  iam.ReverseProxyMatcher{Method: "*", Path: "/oapis/swiss.modelsphere.dev/v1alpha1/*"},
				Upstream: iam.ReverseProxyUpstream{Scheme: target.Scheme, Host: host, Port: int32(port)},
				Directives: iam.ReverseProxyDirectives{
					AuthProxy:  true,
					HeaderDown: []string{consoleAuthErrorHeader + " " + consoleAuthErrorUnauthenticated},
				},
			},
		}},
	})

	handler := srv.Handler()
	token := login(t, handler, "bob", "bob-pw")
	adminToken := login(t, handler, "admin", "admin-pw")

	// Missing/invalid Console session gets 401 with X-Console-Auth-Error header.
	for _, path := range []string{
		"/oapis/console.modelsphere.dev/v1alpha1/capabilities",
		"/oapis/console.modelsphere.dev/v1alpha1/me",
	} {
		rec := do(handler, http.MethodGet, path, "", "")
		if rec.Code != http.StatusUnauthorized || rec.Header().Get(consoleAuthErrorHeader) != consoleAuthErrorUnauthenticated {
			t.Fatalf("%s unauthenticated: code=%d header=%q", path, rec.Code, rec.Header().Get(consoleAuthErrorHeader))
		}
	}

	// Wrong old password returns 401 without marking the session unauthenticated.
	badPwd := do(handler, http.MethodPost, "/oapis/console.modelsphere.dev/v1alpha1/me/password", token, `{"oldPassword":"wrong","newPassword":"NewPassword1!"}`)
	if badPwd.Code != http.StatusUnauthorized || badPwd.Header().Get(consoleAuthErrorHeader) != "" {
		t.Fatalf("wrong password: code=%d header=%q", badPwd.Code, badPwd.Header().Get(consoleAuthErrorHeader))
	}

	// Upstream ReverseProxy 401 cannot spoof X-Console-Auth-Error via body or HeaderDown.
	proxied := do(handler, http.MethodGet, "/oapis/swiss.modelsphere.dev/v1alpha1/catalog", adminToken, "")
	if proxied.Code != http.StatusUnauthorized || proxied.Header().Get(consoleAuthErrorHeader) != "" {
		t.Fatalf("proxied 401: code=%d header=%q", proxied.Code, proxied.Header().Get(consoleAuthErrorHeader))
	}

	dyn := srv.kube.Dynamic().(*dynamicfake.FakeDynamicClient)

	// Transient GetUser failure returns 503 without X-Console-Auth-Error (never falsely logs out).
	failUsers := true
	dyn.PrependReactor("get", "users", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if !failUsers {
			return false, nil, nil
		}
		return true, nil, context.DeadlineExceeded
	})
	for _, path := range []string{
		"/oapis/console.modelsphere.dev/v1alpha1/capabilities",
		"/oapis/console.modelsphere.dev/v1alpha1/me",
		"/oapis/swiss.modelsphere.dev/v1alpha1/catalog",
	} {
		rec := do(handler, http.MethodGet, path, adminToken, "")
		if rec.Code != http.StatusServiceUnavailable || rec.Header().Get(consoleAuthErrorHeader) != "" {
			t.Fatalf("%s transient GetUser: code=%d header=%q", path, rec.Code, rec.Header().Get(consoleAuthErrorHeader))
		}
	}
	failUsers = false

	// Transient authorization lookup failure on /capabilities returns 503.
	failBindings := true
	dyn.PrependReactor("list", "iamrolebindings", func(action k8stesting.Action) (bool, runtime.Object, error) {
		if !failBindings {
			return false, nil, nil
		}
		return true, nil, apierrors.NewServiceUnavailable("apiserver busy")
	})
	capRec := do(handler, http.MethodGet, "/oapis/console.modelsphere.dev/v1alpha1/capabilities", token, "")
	if capRec.Code != http.StatusServiceUnavailable {
		t.Fatalf("transient capabilities authz: code=%d want 503", capRec.Code)
	}
	failBindings = false

	// Deleted user (NotFound) still returns 401 with X-Console-Auth-Error.
	if err := dyn.Resource(iam.UsersGVR).Delete(t.Context(), "bob", metav1.DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{
		"/oapis/console.modelsphere.dev/v1alpha1/capabilities",
		"/oapis/console.modelsphere.dev/v1alpha1/me",
	} {
		rec := do(handler, http.MethodGet, path, token, "")
		if rec.Code != http.StatusUnauthorized || rec.Header().Get(consoleAuthErrorHeader) != consoleAuthErrorUnauthenticated {
			t.Fatalf("%s deleted user: code=%d header=%q", path, rec.Code, rec.Header().Get(consoleAuthErrorHeader))
		}
	}
}
