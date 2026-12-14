package plugincli

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestPluginUploadToChartMuseum(t *testing.T) {
	var gotPath, gotQuery string
	var gotBody []byte
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath = r.URL.Path
		gotQuery = r.URL.RawQuery
		gotBody, _ = io.ReadAll(r.Body)
		w.WriteHeader(http.StatusCreated)
		_, _ = w.Write([]byte(`{"saved":true}`))
	}))
	defer srv.Close()

	archivePath := filepath.Join(t.TempDir(), "canaryd-0.4.2.tgz")
	writeTestTgz(t, archivePath, map[string]string{
		"canaryd/Chart.yaml":  "apiVersion: v2\nname: canaryd\nversion: 0.4.2\ntype: application\n",
		"canaryd/plugin.yaml": "apiVersion: v1\ngroup: modelsphere.dev\nname: canary\nversion: 0.4.2\ndisplayName: Canary\n",
	})

	var out bytes.Buffer
	cmd := New()
	cmd.SetOut(&out)
	cmd.SetErr(&out)
	cmd.SetArgs([]string{"plugin", "upload", archivePath, "--chartmuseum", srv.URL, "--force"})
	if err := cmd.Execute(); err != nil {
		t.Fatalf("Execute() error = %v\noutput:\n%s", err, out.String())
	}
	if gotPath != "/api/charts" || gotQuery != "force=true" || len(gotBody) == 0 {
		t.Fatalf("unexpected ChartMuseum request: path=%q query=%q bodyLen=%d", gotPath, gotQuery, len(gotBody))
	}
	if !strings.Contains(out.String(), "Uploaded modelsphere.dev/canary 0.4.2") {
		t.Fatalf("unexpected output: %s", out.String())
	}
}

func writeTestTgz(t *testing.T, destination string, files map[string]string) {
	t.Helper()
	f, err := os.Create(destination)
	if err != nil {
		t.Fatal(err)
	}
	gz := gzip.NewWriter(f)
	tw := tar.NewWriter(gz)
	for name, content := range files {
		data := []byte(content)
		if err := tw.WriteHeader(&tar.Header{Name: name, Mode: 0644, Size: int64(len(data))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(data); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
}
