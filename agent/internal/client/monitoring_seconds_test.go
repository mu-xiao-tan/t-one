package client_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestHeartbeatNegotiatesSecondMonitoringOnlyAfterBothSidesAdvertise(t *testing.T) {
	for _, tc := range []struct {
		name           string
		server, device bool
		interval       int
	}{
		{"strict old server", false, false, 0},
		{"first heartbeat on new server", true, false, 0},
		{"both advertised", true, true, 10},
		{"server withdrew capability", false, true, 0},
	} {
		t.Run(tc.name, func(t *testing.T) {
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				var body map[string]json.RawMessage
				if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
					http.Error(w, "invalid body", http.StatusBadRequest)
					return
				}
				flag, present := body["monitoringSeconds"]
				if present != tc.device || present && string(flag) != "true" {
					http.Error(w, "invalid capability", http.StatusBadRequest)
					return
				}
				_, _ = fmt.Fprintf(w, `{"data":{"revision":0,"acceptsMonitoringSeconds":%t,"monitoring":{"revision":0,"processNames":[],"probeUrls":[],"thresholds":{"cpu":null,"memory":null,"disk":null},"notify":false,"telemetryVersion":1,"sampleIntervalSeconds":10,"trackedResources":["worker"]}}}`, tc.server)
			}))
			defer server.Close()
			transport := client.Transport{Client: server.Client()}
			policy, err := transport.Heartbeat(t.Context(), server.URL, "credential", client.Heartbeat{MonitoringSeconds: tc.device})
			if err != nil || policy.Monitoring == nil || policy.AcceptsMonitoringSeconds != tc.server || policy.Monitoring.SampleIntervalSeconds != tc.interval {
				t.Fatalf("incorrect capability and effective policy: %+v, %v", policy, err)
			}
			if got := len(policy.Monitoring.TrackedResources); tc.interval == 0 && got != 0 || tc.interval > 0 && got != 1 {
				t.Fatalf("second-level tracking was not negotiated correctly: %v", policy.Monitoring.TrackedResources)
			}
		})
	}
}
