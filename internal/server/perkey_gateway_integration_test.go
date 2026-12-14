package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/config"
	"github.com/modelsphere/console/internal/router"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	meta "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/validation"
)

// TestPerKeyLiveHigress requires an explicitly selected, disposable kind cluster and
// existing ready protected Fleets backed by an OpenAI-compatible chat service.
// It checks real inference traffic and never changes the selected Fleets.
func TestPerKeyLiveHigress(t *testing.T) {
	fleets := os.Getenv("MODELSPHERE_PERKEY_LIVE_FLEETS")
	if fleets == "" {
		t.Skip("set MODELSPHERE_PERKEY_LIVE_FLEETS to one or two existing Fleet names")
	}
	names := strings.Split(fleets, ",")
	if len(names) > 2 || (len(names) == 2 && names[0] == names[1]) {
		t.Fatal("provide one or two distinct Fleets")
	}
	for _, name := range names {
		if len(validation.IsDNS1123Subdomain(name)) != 0 {
			t.Fatal("invalid Fleet name")
		}
	}
	defaultEnv := func(name, fallback string) string {
		if v := os.Getenv("MODELSPHERE_PERKEY_" + name); v != "" {
			return v
		}
		return fallback
	}
	ns, gatewayNS, service := defaultEnv("FLEET_NAMESPACE", ""), defaultEnv("GATEWAY_NAMESPACE", "higress-system"), defaultEnv("GATEWAY_SERVICE", "higress-gateway")
	for _, name := range []string{ns, gatewayNS, service} {
		if len(validation.IsDNS1123Label(name)) != 0 {
			t.Fatal("valid Fleet namespace, gateway namespace and Service required")
		}
	}
	port, err := strconv.Atoi(defaultEnv("GATEWAY_PORT", "80"))
	if err != nil || port < 1 || port > 65535 {
		t.Fatal("invalid gateway Service port")
	}
	host := service + "." + gatewayNS + ".svc"
	site := config.FleetAccess{Site: "kind-live", Namespace: ns, GatewayNamespace: gatewayNS, GatewayURL: defaultEnv("GATEWAY_URL", fmt.Sprintf("http://%s:%d", host, port)), PublicBaseURL: "http://console.test/v1"}
	u, err := site.InferenceGateway()
	if err != nil {
		t.Fatal(err)
	}
	if !net.ParseIP(u.Hostname()).IsLoopback() && u.Hostname() != "localhost" && u.Hostname() != host && u.Hostname() != host+".cluster.local" {
		t.Fatal("gateway must be a local port-forward or the selected Kubernetes Service")
	}
	kube := dedicatedPerKeyKube(t)
	ctx := t.Context()
	var uids, models []string
	for _, name := range names {
		wait, cancel := context.WithTimeout(ctx, 2*time.Minute)
		var fleet *unstructured.Unstructured
		err := pollLiveGateway(wait, func(check context.Context) error {
			f, err := kube.Dynamic().Resource(fleetsGVR).Namespace(ns).Get(check, name, meta.GetOptions{})
			if err != nil {
				return err
			}
			if f.GetUID() == "" || f.GetDeletionTimestamp() != nil || publicFleet(f) || gatewayNamespace(f) != gatewayNS || !observed(f) || !currentCondition(f, "Ready") || !currentCondition(f, "GatewaySynced") {
				return fmt.Errorf("Fleet %s/%s must be protected and ready on the selected gateway", ns, name)
			}
			fleet = f
			return nil
		})
		cancel()
		if err != nil {
			t.Fatal(err)
		}
		uids = append(uids, string(fleet.GetUID()))
		models = append(models, fleetModelName(fleet))
	}
	t.Logf("protected Fleets ready in %s: %s", ns, strings.Join(models, ", "))
	s, _, user, password := newPerKeyKindServer(t, kube, site, names)
	h := s.Handler()
	token := login(t, h, user.Name, password)
	// Independently check the test gateway enforces the published route. A 200
	// through an inadvertently public mock must not count as an end-to-end pass.
	gateway := &http.Client{Transport: s.gatewayTransport, Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	t.Cleanup(gateway.CloseIdleConnections)
	gatewayDenies := func(model, value string) {
		t.Helper()
		wait, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		if err := pollLiveGateway(wait, func(check context.Context) error {
			b, _ := json.Marshal(map[string]any{"model": model, "messages": []map[string]string{{"role": "user", "content": "Reply OK."}}})
			r, err := http.NewRequestWithContext(check, "POST", u.JoinPath("v1/chat/completions").String(), strings.NewReader(string(b)))
			if err != nil {
				return err
			}
			r.Header.Set("Content-Type", "application/json")
			if value != "" {
				r.Header.Set("Authorization", "Bearer "+value)
			}
			res, err := gateway.Do(r)
			if err != nil {
				return err
			}
			defer res.Body.Close()
			if res.StatusCode != http.StatusForbidden && res.StatusCode != http.StatusUnauthorized {
				return fmt.Errorf("ungranted gateway request for %q: got HTTP %d", model, res.StatusCode)
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	req := func(ctx context.Context, method, path, credential, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequestWithContext(ctx, method, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+credential)
		if body != "" {
			r.Header.Set("Content-Type", "application/json")
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, r)
		return rec
	}
	a := s.fleetAccess
	opts := meta.ListOptions{LabelSelector: labels.Set{accessLabel: a.installation}.String()}
	cleanup := func(ctx context.Context) error {
		keys, err := s.keyStore.OwnedKeys(ctx, router.KeyOwner{UID: string(user.UID), SiteID: site.Site})
		if err != nil {
			return err
		}
		for _, k := range keys {
			rec := req(ctx, http.MethodDelete, selfKeyPath+"/"+k.ID, token, "")
			if rec.Code != 204 && rec.Code != 404 {
				return fmt.Errorf("revoke test key: HTTP %d", rec.Code)
			}
		}
		if err := s.keyStore.CleanManagedKeys(ctx, site.Site, a, func(context.Context, router.Key) (bool, error) { return true, nil }); err != nil {
			return err
		}
		all, err := a.consumers.List(ctx, opts)
		if err != nil {
			return err
		}
		secrets, err := kube.Typed().CoreV1().Secrets(ns).List(ctx, opts)
		if err != nil {
			return err
		}
		if len(all.Items) != 0 || len(secrets.Items) != 0 {
			return fmt.Errorf("test-owned resources awaiting removal: %d consumers, %d Secrets", len(all.Items), len(secrets.Items))
		}
		return nil
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute+15*time.Second)
		defer cancel()
		if err := pollLiveGateway(ctx, cleanup); err != nil {
			t.Errorf("cleanup test installation %s in %s: %v", a.installation, ns, err)
		}
	})
	k1 := issueManagedFleetKey(t, h, token, "first", uids[0])
	k2 := issueManagedFleetKey(t, h, token, "second", uids[len(uids)-1])
	t.Log("two independently scoped keys issued")
	mustDiscover := func(k createdKey, expected string) {
		t.Helper()
		wait, cancel := context.WithTimeout(ctx, 2*time.Minute)
		defer cancel()
		err := pollLiveGateway(wait, func(check context.Context) error {
			res := req(check, "GET", "/v1/models", k.Value, "")
			if res.Code != 200 {
				return fmt.Errorf("model discovery HTTP %d", res.Code)
			}
			var list struct{ Data []struct{ ID string } }
			if json.Unmarshal(res.Body.Bytes(), &list) != nil {
				return fmt.Errorf("invalid model list")
			}
			if expected == "" && len(list.Data) == 0 {
				return nil
			}
			if len(list.Data) != 1 || list.Data[0].ID != expected {
				return fmt.Errorf("waiting for %q (visible models: %d)", expected, len(list.Data))
			}
			return nil
		})
		if err != nil {
			c, getErr := a.consumers.Get(ctx, a.consumerName(k.ID), meta.GetOptions{})
			if getErr == nil {
				conditions, _, _ := unstructured.NestedSlice(c.Object, "status", "conditions")
				for _, x := range conditions {
					v, _ := x.(map[string]any)
					t.Logf("consumer condition: %v=%v reason=%v", v["type"], v["status"], v["reason"])
				}
			}
			t.Fatalf("controller-backed model discovery: %v", err)
		}
	}
	chat := func(k createdKey, model string, want int) {
		t.Helper()
		check := func(query context.Context) error {
			b, _ := json.Marshal(map[string]any{"model": model, "messages": []map[string]string{{"role": "user", "content": "Reply OK."}}, "max_tokens": 8})
			rec := req(query, "POST", "/v1/chat/completions", k.Value, string(b))
			if rec.Code != want {
				var e struct{ Error struct{ Code string } }
				_ = json.Unmarshal(rec.Body.Bytes(), &e)
				return fmt.Errorf("chat for %q returned HTTP %d (code %q), want %d", model, rec.Code, e.Error.Code, want)
			}
			if want == 200 {
				var result struct {
					Choices []struct{ Message struct{ Role string } }
				}
				if json.Unmarshal(rec.Body.Bytes(), &result) != nil || len(result.Choices) == 0 || result.Choices[0].Message.Role != "assistant" {
					return fmt.Errorf("gateway response is not an OpenAI chat completion")
				}
			}
			return nil
		}
		// Controller publication can precede gateway application; only this live
		// integration test waits for real inference traffic to succeed.
		if want == 200 {
			wait, cancel := context.WithTimeout(ctx, 2*time.Minute)
			defer cancel()
			if err := pollLiveGateway(wait, check); err != nil {
				t.Fatal(err)
			}
			return
		}
		query, cancel := context.WithTimeout(ctx, 20*time.Second)
		defer cancel()
		if err := check(query); err != nil {
			t.Fatal(err)
		}
	}
	for i, k := range []createdKey{k1, k2} {
		m := models[min(i, len(models)-1)]
		mustDiscover(k, m)
		chat(k, m, 200)
		gatewayDenies(m, "")
	}
	if len(models) == 2 {
		chat(k1, models[1], 403)
		chat(k2, models[0], 403)
		gatewayDenies(models[0], k2.Value)
	}
	original, err := a.consumers.Get(ctx, a.consumerName(k1.ID), meta.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	edit := func(ids []string) {
		t.Helper()
		rec := req(ctx, "GET", selfKeyPath+"/"+k1.ID, token, "")
		requireKeyStatus(t, rec, 200)
		tag := rec.Header().Get("ETag")
		b, _ := json.Marshal(map[string]any{"fleetUIDs": ids})
		requireKeyStatus(t, patchSelfKey(h, token, k1.ID, tag, string(b)), 200)
	}
	edit([]string{})
	mustDiscover(k1, "")
	chat(k1, models[0], 403)
	edit([]string{uids[len(uids)-1]})
	mustDiscover(k1, models[len(models)-1])
	chat(k1, models[len(models)-1], 200)
	c, err := a.consumers.Get(ctx, a.consumerName(k1.ID), meta.GetOptions{})
	if err != nil || c.GetUID() != original.GetUID() {
		t.Fatal("changing scope replaced the consumer")
	}
	if res := req(ctx, "DELETE", selfKeyPath+"/"+k1.ID, token, ""); res.Code != 204 {
		t.Fatalf("delete first key: HTTP %d", res.Code)
	}
	chat(k1, models[len(models)-1], 401)
	mustDiscover(k2, models[len(models)-1])
	chat(k2, models[len(models)-1], 200)
	wait, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	if err := pollLiveGateway(wait, func(check context.Context) error {
		if err := s.keyStore.CleanManagedKeys(check, site.Site, a, func(context.Context, router.Key) (bool, error) { return true, nil }); err != nil {
			return err
		}
		_, err := a.consumers.Get(check, original.GetName(), meta.GetOptions{})
		if !apierrors.IsNotFound(err) {
			return fmt.Errorf("consumer still present or unreadable")
		}
		_, err = kube.Typed().CoreV1().Secrets(ns).Get(check, original.GetName(), meta.GetOptions{})
		if !apierrors.IsNotFound(err) {
			return fmt.Errorf("credential Secret still present or unreadable")
		}
		return nil
	}); err != nil {
		t.Fatalf("consumer and credential cleanup: %v", err)
	}
	gatewayDenies(models[len(models)-1], k1.Value)
	t.Logf("real gateway verified for %s via %s/%s:%d; create, change scope, delete and second-key isolation passed", strings.Join(models, ", "), gatewayNS, service, port)
}

func pollLiveGateway(ctx context.Context, check func(context.Context) error) error {
	var last error
	for {
		cycle, cancel := context.WithTimeout(ctx, 20*time.Second)
		err := check(cycle)
		cancel()
		if err == nil {
			return nil
		}
		if ctx.Err() == nil || last == nil {
			last = err
		}
		select {
		case <-ctx.Done():
			return fmt.Errorf("%w: %v", ctx.Err(), last)
		case <-time.After(time.Second):
		}
	}
}
