package client_test

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestMonitoringNegotiatesWireShapeWithStrictLegacyServer(t *testing.T) {
	for _, capability := range []string{"", `,"telemetryVersion":1`, `,"telemetryVersion":2`} {
		t.Run(capability, func(t *testing.T) {
			expanded := capability == `,"telemetryVersion":1`
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/api/hostAgents/v1/heartbeat":
					_, _ = fmt.Fprintf(w, `{"data":{"revision":0,"monitoring":{"revision":0,"processNames":[],"probeUrls":[],"thresholds":{"cpu":null,"memory":null,"disk":null},"notify":false%s}}}`, capability)
				case "/api/hostAgents/v1/monitoring":
					var payload struct {
						ID string `json:"id"`
						Samples []map[string]json.RawMessage `json:"samples"`
					}
					if err := json.NewDecoder(r.Body).Decode(&payload); err != nil || len(payload.Samples) != 1 {
						http.Error(w, "无效的历史报文", http.StatusBadRequest)
						return
					}
					_, present := payload.Samples[0]["telemetry"]
					if present != expanded || !expanded && len(payload.Samples[0]) != 4 {
						http.Error(w, "监测扩展能力不匹配", http.StatusBadRequest)
						return
					}
					_, _ = fmt.Fprint(w, `{"data":{"ok":true}}`)
				default:
					http.NotFound(w, r)
				}
			}))
			defer server.Close()
			transport := client.Transport{Client: server.Client()}
			policy, err := transport.Heartbeat(t.Context(), server.URL, "credential", client.Heartbeat{})
			if err != nil || policy.Monitoring == nil {
				t.Fatalf("监测策略协商失败：%+v %v", policy, err)
			}
			report := client.MonitoringReport{ID: "acbb7bf7-3e4f-4635-a2e1-0bcc8e444d03", Samples: []client.MonitoringSample{{At: 1_800_000_000_000,
				Telemetry: &client.HostTelemetry{Load: &client.HostLoad{One: 1, Five: 2, Fifteen: 3}}}}}
			wire := report.ForMonitoringPolicy(policy.Monitoring)
			if (wire.ID == report.ID) != expanded || report.ForMonitoringPolicy(policy.Monitoring).ID != wire.ID || report.Samples[0].Telemetry == nil {
				t.Fatal("降级报文 ID 不独立、不稳定，或修改了已封存的采样")
			}
			if err := transport.ReportMonitoring(t.Context(), server.URL, "credential", wire); err != nil {
				t.Fatal(err)
			}
		})
	}
}
