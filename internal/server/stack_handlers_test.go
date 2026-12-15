package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/modelsphere/console/internal/iam"
	"github.com/modelsphere/console/internal/stackops"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

type fakeStackOps struct {
	job         stackops.JobStatus
	started     bool
	status      stackops.StackStatus
	uploadRes   stackops.UploadResult
	installRes  stackops.PluginInstallResult
	uninstalled string
}

func (f *fakeStackOps) StartInstall(_ stackops.InstallRequest) (stackops.JobStatus, bool, error) {
	return f.job, f.started, nil
}

func (f *fakeStackOps) Status(_ context.Context) (stackops.StackStatus, error) {
	return f.status, nil
}

func (f *fakeStackOps) UploadChart(_ context.Context, _ []byte, _ bool) (stackops.UploadResult, error) {
	return f.uploadRes, nil
}

func (f *fakeStackOps) InstallPlugin(_ context.Context, _ stackops.PluginInstallRequest) (stackops.PluginInstallResult, error) {
	return f.installRes, nil
}

func (f *fakeStackOps) UninstallPlugin(_ context.Context, release, _ string) error {
	f.uninstalled = release
	return nil
}

func TestStackOpsEndpointsAuthAndCRUD(t *testing.T) {
	srv := testServer(t)
	ops := &fakeStackOps{
		started: true,
		job: stackops.JobStatus{
			ID:         "install-1",
			BOMVersion: "v0.3.0",
			Namespace:  "modelsphere-system",
			Phase:      "running",
			StartedAt:  time.Now().UTC(),
		},
		status: stackops.StackStatus{
			Namespace:      "modelsphere-system",
			ChartMuseumURL: "http://console-console-chartmuseum.modelsphere-system.svc.cluster.local:8080",
			Charts:         []string{"swiss", "openresty"},
			Releases:       []stackops.ReleaseSummary{{Name: "console", Namespace: "modelsphere-system", Status: "deployed"}},
		},
		uploadRes: stackops.UploadResult{
			ChartMuseumURL: "http://console-console-chartmuseum.modelsphere-system.svc.cluster.local:8080",
			PluginID:       "modelsphere.dev/canary",
			ChartName:      "canaryd",
			Version:        "0.4.2",
		},
		installRes: stackops.PluginInstallResult{
			PluginID:    "modelsphere.dev/canary",
			ReleaseName: "canary",
			Namespace:   "modelsphere-system",
			Version:     "0.4.2",
			Registered:  true,
		},
	}
	srv.SetStackOps(ops)
	h := srv.Handler()

	// Regular non-admin user must receive 403 Forbidden.
	bobTok := login(t, h, "bob", "bob-pw")
	if rec := do(h, http.MethodGet, "/oapis/console.modelsphere.dev/v1alpha1/stack/status", bobTok, ""); rec.Code != http.StatusForbidden {
		t.Fatalf("non-admin stack/status = %d, want 403", rec.Code)
	}

	// Synthetic CLI system:masters token (signed with Console's JWT secret) must succeed
	// without needing a User CRD or human password.
	cliTokObj, err := srv.signer.Mint(&iam.User{
		ObjectMeta: metav1.ObjectMeta{Name: "system:modelsphere-cli"},
		Spec:       iam.UserSpec{Groups: []string{"system:masters"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	cliTok := cliTokObj.AccessToken

	// 1. POST stack/install -> 202 Accepted
	rec := do(h, http.MethodPost, "/oapis/console.modelsphere.dev/v1alpha1/stack/install", cliTok, `{"mirror":"cn"}`)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("stack/install = %d (%s), want 202", rec.Code, rec.Body.String())
	}

	// 2. GET stack/status -> 200 OK
	rec = do(h, http.MethodGet, "/oapis/console.modelsphere.dev/v1alpha1/stack/status", cliTok, "")
	if rec.Code != http.StatusOK {
		t.Fatalf("stack/status = %d (%s), want 200", rec.Code, rec.Body.String())
	}
	var st stackops.StackStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &st); err != nil || len(st.Charts) != 2 {
		t.Fatalf("unexpected status response: %s (%v)", rec.Body.String(), err)
	}

	// 3. POST plugins/upload -> 201 Created
	rec = do(h, http.MethodPost, "/oapis/console.modelsphere.dev/v1alpha1/plugins/upload?force=true", cliTok, string(bytes.Repeat([]byte("a"), 16)))
	if rec.Code != http.StatusCreated {
		t.Fatalf("plugins/upload = %d (%s), want 201", rec.Code, rec.Body.String())
	}

	// 4. POST plugins/install -> 200 OK
	rec = do(h, http.MethodPost, "/oapis/console.modelsphere.dev/v1alpha1/plugins/install", cliTok, `{"chart":"canaryd","version":"0.4.2","register":true}`)
	if rec.Code != http.StatusOK {
		t.Fatalf("plugins/install = %d (%s), want 200", rec.Code, rec.Body.String())
	}

	// 5. DELETE plugins/{release} -> 200 OK
	rec = do(h, http.MethodDelete, "/oapis/console.modelsphere.dev/v1alpha1/plugins/canary", cliTok, "")
	if rec.Code != http.StatusOK || ops.uninstalled != "canary" {
		t.Fatalf("plugins/uninstall = %d (uninstalled=%q), want 200 & canary", rec.Code, ops.uninstalled)
	}
}
