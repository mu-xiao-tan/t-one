package update_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/mu-xiao-tan/t-one/agent/internal/update"
)

const old = "1.9.0"
const target = "1.10.0"
const newBinary = "verified release executable bytes"

var request = update.Request{ID: "assignment-1", Version: target}

const previewOld = "1.10.0-rc.2"
const previewTarget = "1.10.0-rc.10"

type fixture struct {
	ctl       update.Controller
	running   bool
	live      string
	broken    string
	restarts  []string
	reports   []string
	requests  atomic.Int32
	downloads atomic.Int32
}

func newFixture(t *testing.T, running bool, artifact func(map[string]any, []byte) []byte, response func(string, http.ResponseWriter) bool) *fixture {
	t.Helper()
	return newReleaseFixture(t, running, old, target, false, artifact, response)
}

func newReleaseFixture(t *testing.T, running bool, old, target string, preview bool, artifact func(map[string]any, []byte) []byte, response func(string, http.ResponseWriter) bool) *fixture {
	t.Helper()
	root := t.TempDir()
	if err := os.Chmod(root, 0700); err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, "versions", old)
	if err := os.MkdirAll(dir, 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "t-one-agent"), []byte("known-good executable"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(filepath.Join(dir, "t-one-agent"), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("versions/"+old, filepath.Join(root, "current")); err != nil {
		t.Fatal(err)
	}
	pub, priv, err := ed25519.GenerateKey(nil)
	if err != nil {
		t.Fatal(err)
	}
	archive := makeArchive(t, "t-one-agent")
	manifest := map[string]any{"schema": 1, "channel": "stable", "version": target, "os": "linux", "arch": "amd64", "build": "standard", "minKernel": "4.18.0", "protocolMin": 1, "protocolMax": 1, "size": len(archive), "sha256": fmt.Sprintf("%x", sha256.Sum256(archive))}
	if preview {
		manifest["channel"] = "preview"
	}
	if artifact != nil {
		archive = artifact(manifest, archive)
	}
	body, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	sig := ed25519.Sign(priv, body)
	f := &fixture{running: running}
	if running {
		f.live = old
	}
	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		f.requests.Add(1)
		if strings.HasSuffix(r.URL.Path, ".tar.gz") || strings.HasSuffix(r.URL.Path, ".tgz") {
			f.downloads.Add(1)
		}
		if response != nil && response(r.URL.Path, w) {
			return
		}
		path := r.URL.Path
		if preview {
			var ok bool
			path, ok = strings.CutPrefix(path, "/releases")
			if !ok || !strings.HasPrefix(path, "/download/") || r.URL.RawQuery != "" {
				t.Errorf("unexpected preview request: %s", r.URL)
				http.NotFound(w, r)
				return
			}
		}
		switch path {
		case "/tags/agent-v" + target:
			fmt.Fprintf(w, `{"tag_name":"agent-v%s","draft":false,"prerelease":false}`, target)
		case "/download/agent-v" + target + "/t-one-agent-linux-amd64-standard.manifest.json":
			w.Write(body)
		case "/download/agent-v" + target + "/t-one-agent-linux-amd64-standard.manifest.sig":
			w.Write(sig)
		case "/download/agent-v" + target + "/t-one-agent-linux-amd64-standard.tar.gz", "/download/agent-v" + target + "/t-one-agent-linux-amd64-standard.tgz":
			if strings.HasSuffix(path, ".tgz") != preview {
				t.Errorf("unexpected release archive path: %s", path)
				http.NotFound(w, r)
				return
			}
			w.Write(archive)
		default:
			http.NotFound(w, r)
		}
	})
	var server *httptest.Server
	var store update.Store
	if preview {
		server = httptest.NewTLSServer(handler)
		store.PreviewURL = server.URL + "/releases/"
	} else {
		server = httptest.NewServer(handler)
		store.URL = server.URL
	}
	t.Cleanup(server.Close)
	store.Client, store.PublicKey = server.Client(), pub
	f.ctl = update.Controller{
		Root: root, Store: store,
		Identity: update.Identity{OS: "linux", Arch: "amd64", Build: "standard", Protocol: 1, Kernel: "6.12.0-test"},
		Service: update.Service{
			Running: func(context.Context) (bool, error) { return f.running, nil },
			Restart: func(context.Context) error {
				version := f.current(t)
				f.restarts = append(f.restarts, version)
				f.running, f.live = true, version
				return nil
			},
			Stop: func(context.Context) error {
				f.running, f.live = false, ""
				return nil
			},
			Health: func(_ context.Context, version string) error {
				if !f.running || f.live != version || version == f.broken {
					return errors.New("managed process is not ready")
				}
				return nil
			},
		},
		Report: func(_ context.Context, result update.Result) error {
			if result.ID != request.ID || result.Version != target {
				t.Fatalf("unexpected report: %+v", result)
			}
			f.reports = append(f.reports, result.Status)
			return nil
		},
	}
	return f
}

func makeArchive(t *testing.T, names ...string) []byte {
	t.Helper()
	var data bytes.Buffer
	gz := gzip.NewWriter(&data)
	tw := tar.NewWriter(gz)
	for _, name := range names {
		if err := tw.WriteHeader(&tar.Header{Name: name, Size: int64(len(newBinary)), Mode: 0777, Typeflag: tar.TypeReg, Format: tar.FormatUSTAR}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(newBinary)); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := gz.Close(); err != nil {
		t.Fatal(err)
	}
	return data.Bytes()
}

func (f *fixture) current(t *testing.T) string {
	t.Helper()
	link, err := os.Readlink(filepath.Join(f.ctl.Root, "current"))
	if err != nil {
		t.Fatal(err)
	}
	return strings.TrimPrefix(link, "versions/")
}

func TestCheckThenApplyVerifiedRelease(t *testing.T) {
	f := newFixture(t, true, nil, nil)
	ctx := context.Background()
	if version, err := f.ctl.Check(ctx, target); err != nil || version != target || f.downloads.Load() != 0 || f.current(t) != old {
		t.Fatalf("Check = %q, %v; downloads = %d, current = %s", version, err, f.downloads.Load(), f.current(t))
	}
	result, err := f.ctl.Apply(ctx, request)
	if err != nil || result.Status != update.Succeeded || f.current(t) != target || !reflect.DeepEqual(f.restarts, []string{target}) || !reflect.DeepEqual(f.reports, []string{update.Updating, update.Succeeded}) {
		t.Fatalf("Apply = %+v, %v; restarts = %v, reports = %v, current = %s", result, err, f.restarts, f.reports, f.current(t))
	}
	binary := filepath.Join(f.ctl.Root, "current", "t-one-agent")
	if data, err := os.ReadFile(binary); err != nil || string(data) != newBinary {
		t.Fatalf("installed bytes = %q, %v", data, err)
	}
	if info, err := os.Stat(binary); err != nil || info.Mode().Perm() != 0755 {
		t.Fatalf("unexpected executable mode: %v, %v", info, err)
	}
	if _, err := f.ctl.Apply(ctx, request); err != nil || f.downloads.Load() != 1 || len(f.restarts) != 1 || len(f.reports) != 2 {
		t.Fatalf("replayed request repeated effects: %v, downloads=%d, restarts=%v, reports=%v", err, f.downloads.Load(), f.restarts, f.reports)
	}
}

func TestPreviewReleaseChecksAppliesAndRecoversReport(t *testing.T) {
	f := newReleaseFixture(t, true, previewOld, previewTarget, true, nil, nil)
	ctx := t.Context()
	req := update.Request{ID: request.ID, Version: previewTarget}
	if version, err := f.ctl.Check(ctx, req.Version); err != nil || version != previewTarget || f.downloads.Load() != 0 || f.current(t) != previewOld {
		t.Fatalf("Check = %q, %v; downloads=%d, current=%s", version, err, f.downloads.Load(), f.current(t))
	}
	report := f.ctl.Report
	f.ctl.Report = func(ctx context.Context, result update.Result) error {
		if result.Status == update.Succeeded {
			return errors.New("result endpoint offline")
		}
		return report(ctx, result)
	}
	if got, err := f.ctl.Apply(ctx, req); err == nil || got.Status != update.Succeeded || f.live != previewTarget || f.current(t) != previewTarget {
		t.Fatalf("Apply = %+v, %v; live=%s, current=%s", got, err, f.live, f.current(t))
	}
	if data, err := os.ReadFile(filepath.Join(f.ctl.Root, "current", "t-one-agent")); err != nil || string(data) != newBinary {
		t.Fatalf("installed bytes = %q, %v", data, err)
	}
	f.ctl.Report = report
	if got, err := f.ctl.Recover(ctx); err != nil || got.Status != update.Succeeded {
		t.Fatalf("Recover = %+v, %v", got, err)
	}
	if got, err := f.ctl.Apply(ctx, req); err != nil || got.Status != update.Succeeded || f.downloads.Load() != 1 || !reflect.DeepEqual(f.restarts, []string{previewTarget}) || !reflect.DeepEqual(f.reports, []string{update.Updating, update.Succeeded}) {
		t.Fatalf("Replay = %+v, %v; downloads=%d, restarts=%v, reports=%v", got, err, f.downloads.Load(), f.restarts, f.reports)
	}
}

func TestPreviewReleaseRejectsCrossChannelAndDowngradeWithoutNetwork(t *testing.T) {
	f := newReleaseFixture(t, true, previewOld, previewTarget, true, nil, nil)
	for _, version := range []string{"", "1.10.0", "1.10.0-rc.1", "1.10.0-rc.0", "1.10.0-rc.02", "1.10.0-rc.2+build"} {
		if got, err := f.ctl.Check(t.Context(), version); err == nil {
			t.Errorf("Check(%q) accepted target: %q", version, got)
		}
		if got, err := f.ctl.Apply(t.Context(), update.Request{Version: version}); err == nil {
			t.Errorf("Apply(%q) accepted target: %+v", version, got)
		}
	}
	if got, err := f.ctl.Check(t.Context(), previewOld); err != nil || got != "" {
		t.Fatalf("Check(current) = %q, %v", got, err)
	}
	if f.requests.Load() != 0 || f.current(t) != previewOld || len(f.restarts) != 0 {
		t.Fatalf("rejected targets had effects: requests=%d, current=%s, restarts=%v", f.requests.Load(), f.current(t), f.restarts)
	}
}

func TestPreviewReleaseRejectsUntrustedAssets(t *testing.T) {
	for _, name := range []string{"wrong key", "wrong manifest channel", "redirect", "plaintext source"} {
		t.Run(name, func(t *testing.T) {
			f := newReleaseFixture(t, true, previewOld, previewTarget, true, func(m map[string]any, archive []byte) []byte {
				if name == "wrong manifest channel" {
					m["channel"] = "prerelease"
				}
				return archive
			}, func(p string, w http.ResponseWriter) bool {
				if name == "redirect" && strings.HasSuffix(p, ".manifest.json") {
					w.Header().Set("Location", "/releases/download/redirected")
					w.WriteHeader(http.StatusFound)
					return true
				}
				return false
			})
			if name == "wrong key" {
				pub, _, err := ed25519.GenerateKey(nil)
				if err != nil {
					t.Fatal(err)
				}
				f.ctl.Store.PublicKey = pub
			} else if name == "plaintext source" {
				f.ctl.Store.PreviewURL = strings.Replace(f.ctl.Store.PreviewURL, "https://", "http://", 1)
			}
			got, err := f.ctl.Apply(t.Context(), update.Request{ID: request.ID, Version: previewTarget})
			if err == nil || got.Status != update.Failed || f.current(t) != previewOld || f.downloads.Load() != 0 || len(f.restarts) != 0 || !reflect.DeepEqual(f.reports, []string{update.Failed}) {
				t.Fatalf("Apply = %+v, %v; current=%s, downloads=%d, restarts=%v, reports=%v", got, err, f.current(t), f.downloads.Load(), f.restarts, f.reports)
			}
			if name == "redirect" && f.requests.Load() != 1 || name == "plaintext source" && f.requests.Load() != 0 {
				t.Fatalf("unexpected network requests: %d", f.requests.Load())
			}
		})
	}
}

func TestPreviewReleaseRecoversInterruptedActivation(t *testing.T) {
	f := newReleaseFixture(t, true, previewOld, previewTarget, true, nil, nil)
	ctx := t.Context()
	req := update.Request{ID: request.ID, Version: previewTarget}
	restart := f.ctl.Service.Restart
	const crash = "preview updater interrupted"
	f.ctl.Service.Restart = func(context.Context) error { panic(crash) }
	func() {
		defer func() {
			if got := recover(); got != crash {
				t.Fatalf("expected interruption after selecting candidate, got %v", got)
			}
		}()
		f.ctl.Apply(ctx, req)
	}()
	if f.current(t) != previewTarget {
		t.Fatalf("expected candidate selected before crash; current=%s", f.current(t))
	}
	f.ctl.Service.Restart = restart
	if got, err := f.ctl.Recover(ctx); err == nil || got.Status != update.RolledBack || f.live != previewOld || f.current(t) != previewOld || !reflect.DeepEqual(f.reports, []string{update.Updating, update.RolledBack}) {
		t.Fatalf("Recover = %+v, %v; live=%s, current=%s, reports=%v", got, err, f.live, f.current(t), f.reports)
	}
}

func TestPreviewReleasePendingStartStaysStoppedUntilValidated(t *testing.T) {
	f := newReleaseFixture(t, false, previewOld, previewTarget, true, nil, nil)
	ctx := t.Context()
	req := update.Request{ID: request.ID, Version: previewTarget}
	if got, err := f.ctl.Apply(ctx, req); err != nil || got.Status != update.PendingStart || f.current(t) != previewTarget || f.running {
		t.Fatalf("Apply = %+v, %v; current=%s, running=%t", got, err, f.current(t), f.running)
	}
	if got, err := f.ctl.Recover(ctx); err != nil || got.Status != update.PendingStart || len(f.restarts) != 0 || f.running {
		t.Fatalf("Recover = %+v, %v; running=%t, restarts=%v", got, err, f.running, f.restarts)
	}
	f.broken = previewTarget
	if got, err := f.ctl.Start(ctx); err == nil || got.Status != update.RolledBack || f.running || f.current(t) != previewOld || !reflect.DeepEqual(f.reports, []string{update.Updating, update.PendingStart, update.RolledBack}) {
		t.Fatalf("Start = %+v, %v; current=%s, running=%t, reports=%v", got, err, f.current(t), f.running, f.reports)
	}
}

func TestFormalUpdaterDoesNotApplyPreviewTarget(t *testing.T) {
	f := newFixture(t, true, nil, nil)
	if result, err := f.ctl.Apply(t.Context(), update.Request{ID: request.ID, Version: previewTarget}); err == nil || result.Status != "" {
		t.Fatalf("formal updater accepted preview target: %+v, %v", result, err)
	}
	if f.requests.Load() != 0 || f.current(t) != old || len(f.reports) != 0 || len(f.restarts) != 0 {
		t.Fatalf("preview target had formal updater effects: requests=%d, current=%s, reports=%v, restarts=%v", f.requests.Load(), f.current(t), f.reports, f.restarts)
	}
}

func TestRejectsUntrustedReleasesWithoutSwitching(t *testing.T) {
	for _, tc := range []struct {
		name     string
		mutate   func(*fixture)
		artifact func(map[string]any, []byte) []byte
		response func(string, http.ResponseWriter) bool
		wantGet  int32
	}{
		{name: "missing key", mutate: func(f *fixture) { f.ctl.Store.PublicKey = nil }},
		{name: "wrong key", mutate: func(f *fixture) { f.ctl.Store.PublicKey = make(ed25519.PublicKey, ed25519.PublicKeySize) }},
		{name: "different target build", artifact: func(m map[string]any, b []byte) []byte { m["build"] = "other"; return b }},
		{name: "unsupported protocol", artifact: func(m map[string]any, b []byte) []byte { m["protocolMin"], m["protocolMax"] = 2, 3; return b }},
		{name: "unsupported kernel", artifact: func(m map[string]any, b []byte) []byte { m["minKernel"] = "99.0.0"; return b }},
		{name: "prerelease flag", response: func(p string, w http.ResponseWriter) bool {
			if !strings.HasPrefix(p, "/tags/") {
				return false
			}
			fmt.Fprintf(w, `{"tag_name":"agent-v%s","draft":false,"prerelease":true}`, target)
			return true
		}},
		{name: "truncated download", artifact: func(_ map[string]any, b []byte) []byte { return b[:len(b)-1] }, wantGet: 1},
		{name: "tampered archive bytes", artifact: func(_ map[string]any, b []byte) []byte { b[len(b)-1] ^= 1; return b }, wantGet: 1},
		{name: "injected redirect", response: func(p string, w http.ResponseWriter) bool {
			if !strings.HasSuffix(p, ".tar.gz") {
				return false
			}
			w.Header().Set("Location", "http://169.254.169.254/latest")
			w.WriteHeader(http.StatusFound)
			return true
		}, wantGet: 1},
	} {
		t.Run(tc.name, func(t *testing.T) {
			f := newFixture(t, true, tc.artifact, tc.response)
			if tc.mutate != nil {
				tc.mutate(f)
			}
			result, err := f.ctl.Apply(context.Background(), request)
			if err == nil || result.Status != update.Failed || f.current(t) != old || len(f.restarts) != 0 || f.downloads.Load() != tc.wantGet || !reflect.DeepEqual(f.reports, []string{update.Failed}) {
				t.Fatalf("Apply = %+v, %v; current=%s, restarts=%v, downloads=%d, reports=%v", result, err, f.current(t), f.restarts, f.downloads.Load(), f.reports)
			}
		})
	}
}

func TestRejectsSignedArchiveExtrasAndTraversal(t *testing.T) {
	for _, names := range [][]string{{"../t-one-agent"}, {"t-one-agent", "other"}, {"t-one-agent", "t-one-agent"}} {
		f := newFixture(t, true, func(m map[string]any, _ []byte) []byte {
			archive := makeArchive(t, names...)
			m["size"], m["sha256"] = len(archive), fmt.Sprintf("%x", sha256.Sum256(archive))
			return archive
		}, nil)
		result, err := f.ctl.Apply(context.Background(), request)
		if err == nil || result.Status != update.Failed || f.current(t) != old || len(f.restarts) != 0 {
			t.Fatalf("accepted signed archive with names %v: %+v, %v", names, result, err)
		}
	}
}

func TestRejectsDowngradeAndUnstableVersion(t *testing.T) {
	f := newFixture(t, true, nil, func(p string, w http.ResponseWriter) bool {
		t.Errorf("rejected target unexpectedly requested %s", p)
		return false
	})
	for _, version := range []string{"1.8.99", "1.10.0-rc.1", "01.10.0", "1.10.0+build", "../1.10.0"} {
		if _, err := f.ctl.Check(context.Background(), version); err == nil {
			t.Errorf("Check accepted %q", version)
		}
	}
	if got, err := f.ctl.Check(context.Background(), old); got != "" || err != nil {
		t.Fatalf("Check(current) = %q, %v", got, err)
	}
}

func TestUnacknowledgedPolicyCannotActivate(t *testing.T) {
	f := newFixture(t, true, nil, nil)
	f.ctl.Report = func(_ context.Context, got update.Result) error {
		if got.Status != update.Updating || f.current(t) != old {
			t.Fatalf("attempt was activated before acknowledgement: %+v", got)
		}
		return errors.New("assignment paused")
	}
	if _, err := f.ctl.Apply(context.Background(), request); err == nil || f.current(t) != old || len(f.restarts) != 0 {
		t.Fatalf("unacknowledged assignment changed installation, err = %v", err)
	}
}

func TestPendingStartSettlesOnlyAfterExplicitStart(t *testing.T) {
	for _, broken := range []bool{false, true} {
		f := newFixture(t, false, nil, nil)
		if broken {
			f.broken = target
		}
		ctx := context.Background()
		if got, err := f.ctl.Apply(ctx, request); err != nil || got.Status != update.PendingStart || f.running || f.current(t) != target {
			t.Fatalf("stopped update = %+v, %v; running=%v, current=%s", got, err, f.running, f.current(t))
		}
		if got, err := f.ctl.Recover(ctx); err != nil || got.Status != update.PendingStart || f.running || len(f.restarts) != 0 {
			t.Fatalf("Recover activated stopped Agent: %+v, %v", got, err)
		}
		got, err := f.ctl.Start(ctx)
		if broken {
			if err == nil || got.Status != update.RolledBack || f.running || f.current(t) != old {
				t.Fatalf("failed pending Start = %+v, %v; current=%s, running=%v", got, err, f.current(t), f.running)
			}
		} else if err != nil || got.Status != update.Succeeded || !f.running || f.live != target {
			t.Fatalf("healthy pending Start = %+v, %v; live=%s", got, err, f.live)
		}
		if !reflect.DeepEqual(f.reports, []string{update.Updating, update.PendingStart, got.Status}) {
			t.Fatalf("unexpected reports = %v", f.reports)
		}
	}
}

func TestInterruptedSwitchRollsBackAfterLockRelease(t *testing.T) {
	f := newFixture(t, true, nil, nil)
	ctx := context.Background()
	restart := f.ctl.Service.Restart
	const crash = "interrupted updater"
	f.ctl.Service.Restart = func(context.Context) error {
		if f.current(t) != target {
			t.Fatal("expected activation to have switched symlink")
		}
		if _, err := f.ctl.Recover(ctx); !errors.Is(err, update.ErrBusy) {
			t.Fatalf("concurrent recovery returned %v, want ErrBusy", err)
		}
		panic(crash)
	}
	func() {
		defer func() {
			if got := recover(); got != crash {
				t.Fatalf("expected interruption in service hook, got %v", got)
			}
		}()
		f.ctl.Apply(ctx, request)
	}()
	f.ctl.Service.Restart = restart
	if got, err := f.ctl.Recover(ctx); err == nil || got.Status != update.RolledBack || f.live != old || f.current(t) != old {
		t.Fatalf("crash recovery = %+v, %v; live=%s current=%s", got, err, f.live, f.current(t))
	}
	if got, err := f.ctl.Apply(ctx, request); err == nil || got.Status != update.RolledBack || f.downloads.Load() != 1 {
		t.Fatalf("failed update was retried: %+v, %v, downloads=%d", got, err, f.downloads.Load())
	}
}

func TestRecoversWhenRollbackRestartAndTerminalReportFail(t *testing.T) {
	f := newFixture(t, true, nil, nil)
	ctx := context.Background()
	f.broken = target
	restart := f.ctl.Service.Restart
	f.ctl.Service.Restart = func(ctx context.Context) error {
		if f.current(t) == old {
			return errors.New("old release restart temporarily failed")
		}
		return restart(ctx)
	}
	if got, err := f.ctl.Apply(ctx, request); err == nil || got.Status != update.Failed || !reflect.DeepEqual(f.reports, []string{update.Updating}) {
		t.Fatalf("incomplete rollback = %+v, %v; reports=%v", got, err, f.reports)
	}
	f.ctl.Service.Restart = restart
	report := f.ctl.Report
	f.ctl.Report = func(context.Context, update.Result) error { return errors.New("result endpoint offline") }
	if got, err := f.ctl.Recover(ctx); err == nil || got.Status != update.RolledBack || f.live != old {
		t.Fatalf("physical rollback = %+v, %v; live=%s", got, err, f.live)
	}
	f.ctl.Report = report
	if got, err := f.ctl.Recover(ctx); err != nil || got.Status != update.RolledBack || !reflect.DeepEqual(f.reports, []string{update.Updating, update.RolledBack}) {
		t.Fatalf("report recovery = %+v, %v; reports=%v", got, err, f.reports)
	}
}

func TestStableReleaseUpdatesSameVersionRCAndCanRollBackToRC(t *testing.T) {
	f := newFixture(t, false, nil, nil)
	versions := filepath.Join(f.ctl.Root, "versions")
	rc := target + "-rc.2"
	if err := os.Rename(filepath.Join(versions, old), filepath.Join(versions, rc)); err != nil {
		t.Fatal(err)
	}
	current := filepath.Join(f.ctl.Root, "current")
	if err := os.Remove(current); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("versions/"+rc, current); err != nil {
		t.Fatal(err)
	}
	f.broken = target
	ctx := context.Background()
	if got, err := f.ctl.Apply(ctx, request); err != nil || got.Status != update.PendingStart || f.current(t) != target {
		t.Fatalf("update over RC = %+v, %v; current=%s", got, err, f.current(t))
	}
	if got, err := f.ctl.Start(ctx); err == nil || got.Status != update.RolledBack || f.current(t) != rc || f.running {
		t.Fatalf("rollback to RC = %+v, %v; current=%s, running=%v", got, err, f.current(t), f.running)
	}
}

func TestRejectsSignedLinkAndGzipConcatenation(t *testing.T) {
	for _, name := range []string{"link", "concatenated gzip"} {
		t.Run(name, func(t *testing.T) {
			f := newFixture(t, true, func(m map[string]any, archive []byte) []byte {
				if name == "link" {
					var data bytes.Buffer
					gz := gzip.NewWriter(&data)
					tw := tar.NewWriter(gz)
					if err := tw.WriteHeader(&tar.Header{Name: "t-one-agent", Typeflag: tar.TypeSymlink, Linkname: "/bin/false", Format: tar.FormatUSTAR}); err != nil {
						t.Fatal(err)
					}
					if err := errors.Join(tw.Close(), gz.Close()); err != nil {
						t.Fatal(err)
					}
					archive = data.Bytes()
				} else {
					archive = append(archive, archive...)
				}
				m["size"], m["sha256"] = len(archive), fmt.Sprintf("%x", sha256.Sum256(archive))
				return archive
			}, nil)
			if got, err := f.ctl.Apply(context.Background(), request); err == nil || got.Status != update.Failed || f.current(t) != old || len(f.restarts) != 0 {
				t.Fatalf("accepted signed %s: %+v, %v", name, got, err)
			}
		})
	}
}
