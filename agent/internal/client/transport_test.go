package client_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestUsesHTTPSApplicationBaseWithoutSendingCredentialsAcrossRedirects(t *testing.T) {
	var leaked bool
	other := httptest.NewTLSServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { leaked = true }))
	defer other.Close()
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		data, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/test/api/hostAgents/v1/enroll" || r.Header.Get("Authorization") != "" || !strings.Contains(string(data), "device-invite") {
			t.Errorf("wrong enrollment request to %s", r.URL.Path)
		}
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer server.Close()

	// Trust the test certificate without allowing redirects, like the default transport.
	c := server.Client()
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	transport := client.Transport{Client: c}
	if _, err := transport.Enroll(context.Background(), server.URL+"/test", "device-invite"); err == nil || !strings.Contains(err.Error(), "307") {
		t.Fatalf("redirect should fail before enrollment, got %v", err)
	}
	if leaked {
		t.Fatal("redirect target received request")
	}
}

func TestAuthenticatedHeartbeatReadsBoundedResponse(t *testing.T) {
	const token = "an-opaque-device-credential-for-test"
	server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/main/api/hostAgents/v1/heartbeat" || r.Header.Get("Authorization") != "Bearer "+token {
			t.Errorf("unexpected request to %s", r.URL.Path)
		}
		if r.Header.Get("Content-Type") != "application/json" {
			t.Error("expected JSON")
		}
		fmt.Fprintln(w, `{"data":{"revision":2,"intervalSeconds":15,"update":null}}`)
	}))
	defer server.Close()
	transport := client.Transport{Client: server.Client()}
	policy, err := transport.Heartbeat(context.Background(), server.URL+"/main", token, client.Heartbeat{Version: "0.1.0", OS: "linux", Arch: "amd64", Build: "standard", AppliedRevision: 1, IntervalSeconds: 30})
	if err != nil || policy.Revision != 2 || policy.IntervalSeconds == nil || *policy.IntervalSeconds != 15 {
		t.Fatalf("device could not apply assigned 15s policy: %+v %v", policy, err)
	}
}

func TestPreviewCapabilityHeartbeatWireFormat(t *testing.T) {
	const field = "previewUpdates"
	for _, tc := range []struct {
		name, policy  string
		send, accepts bool
	}{
		{name: "strict legacy server", policy: ``, send: false, accepts: false},
		{name: "server advertises opt-in", policy: `,"acceptsPreviewUpdates":true`, send: false, accepts: true},
		{name: "client opted in", policy: `,"acceptsPreviewUpdates":true`, send: true, accepts: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
					t.Error(err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				got, present := request[field]
				if tc.send != present || (present && string(got) != "true") {
					t.Errorf("%s = %s (present=%t), capability sent=%t", field, got, present, tc.send)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				fmt.Fprintf(w, `{"data":{"revision":2,"intervalSeconds":30,"update":null%s}}`, tc.policy)
			}))
			defer server.Close()
			transport := client.Transport{Client: server.Client()}
			policy, err := transport.Heartbeat(t.Context(), server.URL, "test-device", client.Heartbeat{Version: "1.2.3-rc.5", PreviewUpdates: tc.send})
			if err != nil || policy.Revision != 2 || policy.AcceptsPreviewUpdates != tc.accepts {
				t.Fatalf("heartbeat result = %+v, err=%v; accepts preview updates=%v", policy, err, tc.accepts)
			}
		})
	}
}

func TestMonitoringNegotiationNeverChangesTheHeartbeatRequest(t *testing.T) {
	for _, tt := range []struct {
		name, os, suffix string
		want             bool
	}{
		{"legacy strict server", "linux", ``, false},
		{"monitoring-capable Linux", "linux", `,"monitoring":{"revision":7,"processNames":[],"probeUrls":[],"thresholds":{"cpu":null,"memory":null,"disk":null},"notify":false}`, true},
		{"malformed extension", "linux", `,"monitoring":{"revision":"bad"}`, false},
		{"legacy strict server for Windows", "windows", ``, false},
		{"monitoring-capable Windows", "windows", `,"monitoring":{"revision":7,"processNames":["notepad.exe"],"probeUrls":[],"thresholds":{"cpu":null,"memory":null,"disk":null},"notify":false}`, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var request client.Heartbeat
				decoder := json.NewDecoder(r.Body)
				decoder.DisallowUnknownFields()
				if err := decoder.Decode(&request); err != nil || request.OS != tt.os || request.AppliedRevision != 1 || request.ResourceSnapshot != nil {
					t.Errorf("unexpected heartbeat request: %+v, %v", request, err)
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				fmt.Fprintf(w, `{"data":{"revision":2,"intervalSeconds":30,"update":null%s}}`, tt.suffix)
			}))
			defer server.Close()
			transport := client.Transport{Client: server.Client()}
			policy, err := transport.Heartbeat(context.Background(), server.URL, "test-device", client.Heartbeat{Version: "0.1.0", OS: tt.os, Arch: "amd64", Build: "standard", AppliedRevision: 1, IntervalSeconds: 30})
			if err != nil || policy.Revision != 2 || (policy.Monitoring != nil) != tt.want || (tt.want && policy.Monitoring.Revision != 7) {
				t.Fatalf("heartbeat result = %+v err=%v, monitoring wanted=%v", policy, err, tt.want)
			}
		})
	}
}

func TestMonitoringReportRequiresExplicit200Acknowledgement(t *testing.T) {
	for _, tt := range []struct {
		status int
		body   string
		acked  bool
	}{
		{200, `{"data":{"ok":true}}`, true},
		{201, `{"data":{"ok":true}}`, false},
		{200, `{"data":{"ok":false}}`, false},
		{200, `{"data":{"ok":"true"}}`, false},
		{500, `{"data":{"ok":true}}`, false},
	} {
		t.Run(fmt.Sprintf("%d %s", tt.status, tt.body), func(t *testing.T) {
			const body = `{"id":"b17cb08c-f895-4124-b68f-b06ab282afb4","samples":[{"at":1800000000000,"cpuPercent":null,"memoryPercent":null,"rootDiskPercent":null}]}`
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				got, err := io.ReadAll(r.Body)
				if r.Method != http.MethodPost || r.URL.Path != "/base/api/hostAgents/v1/monitoring" || r.Header.Get("Authorization") != "Bearer test-device" || err != nil || string(got) != body {
					t.Errorf("wrong monitoring submission: %s %s %s, %v", r.Method, r.URL.Path, got, err)
				}
				w.WriteHeader(tt.status)
				fmt.Fprint(w, tt.body)
			}))
			defer server.Close()
			transport := client.Transport{Client: server.Client()}
			err := transport.ReportMonitoring(context.Background(), server.URL+"/base", "test-device", client.MonitoringReport{ID: "b17cb08c-f895-4124-b68f-b06ab282afb4", Samples: []client.MonitoringSample{{At: 1_800_000_000_000}}})
			if (err == nil) != tt.acked {
				t.Fatalf("acked = %v, want %v; %v", err == nil, tt.acked, err)
			}
		})
	}
}
