package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

type dockerSyncFixture struct {
	optIns  []dockerSnapshotOptions
	job     client.DockerJob
	wantJob bool
	stop    context.CancelFunc
}

func (d *dockerSyncFixture) snapshot(_ context.Context, options dockerSnapshotOptions) client.DockerSnapshot {
	d.optIns = append(d.optIns, options)
	row := client.DockerContainer{Image: "nginx:stable", Eligibility: "unmanaged"}
	if options.candidateImage {
		ref := "docker.io/library/nginx:stable"
		row.CandidateImage = &ref
	}
	if options.imageCheck {
		row.ImageCheck = &client.DockerImageCheck{Status: "pending"}
	}
	return client.DockerSnapshot{Availability: "available", Containers: []client.DockerContainer{row}}
}

func (d *dockerSyncFixture) update(_ context.Context, job client.DockerJob) *client.DockerResult {
	d.job, d.wantJob = job, true
	d.stop()
	return nil
}

func TestDockerSyncOnlySendsCandidateWithExplicitServerCapability(t *testing.T) {
	for _, tt := range []struct {
		name   string
		probe  string
		optIn  dockerSnapshotOptions
		status int
	}{
		{"旧看板无 Docker API", "", dockerSnapshotOptions{}, http.StatusNotFound},
		{"旧看板严格校验原字段", `{"data":{"job":null}}`, dockerSnapshotOptions{}, http.StatusOK},
		{"新版看板接受候选引用", `{"data":{"job":null,"candidateImage":true}}`, dockerSnapshotOptions{candidateImage: true}, http.StatusOK},
		{"新版看板接受独立检查结果", `{"data":{"job":null,"candidateImage":true,"imageCheck":true}}`, dockerSnapshotOptions{true, true}, http.StatusOK},
	} {
		t.Run(tt.name, func(t *testing.T) {
			ctx, stop := context.WithTimeout(t.Context(), 5*time.Second)
			defer stop()
			const jobID = "6810b36b-0f3d-4197-a932-67ac1c99fc95"
			const credential = "agent-fixture"
			server := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost || r.URL.Path != "/main/api/hostAgents/v1/dockerSync" || r.Header.Get("Authorization") != "Bearer "+credential {
					t.Errorf("Docker 请求方法、路径或设备凭据不符")
					stop()
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				body, err := io.ReadAll(r.Body)
				if err == nil && string(body) == "{}" {
					if tt.status == http.StatusNotFound {
						stop()
						w.WriteHeader(tt.status)
						return
					}
					fmt.Fprint(w, tt.probe)
					return
				}
				if err != nil || strings.Contains(string(body), `"candidateImage"`) != tt.optIn.candidateImage || strings.Contains(string(body), `"imageCheck"`) != tt.optIn.imageCheck {
					t.Errorf("快照没有遵守看板协商：%s (%v)", body, err)
				}
				var request struct {
					Snapshot client.DockerSnapshot `json:"snapshot"`
				}
				if err := json.Unmarshal(body, &request); err != nil || request.Snapshot.Availability != "available" || len(request.Snapshot.Containers) != 1 {
					t.Errorf("协商后必须继续报告库存：%s (%v)", body, err)
				}
				fmt.Fprintf(w, `{"data":{"job":{"id":%q}}}`, jobID)
			}))
			defer server.Close()
			local := dockerSyncFixture{stop: stop}
			app := application{transport: &client.Transport{Client: server.Client()}}
			app.syncAgentDocker(ctx, identity{Server: server.URL + "/main", Credential: credential}, &local)
			if tt.status == http.StatusNotFound {
				if len(local.optIns) != 0 || local.wantJob {
					t.Fatalf("无 Docker API 的看板不应触发本机助手：%+v", local)
				}
			} else if len(local.optIns) != 1 || local.optIns[0] != tt.optIn || !local.wantJob || local.job.ID != jobID {
				t.Fatalf("应协商快照格式并领取原有类型任务，实际 %+v", local)
			}
		})
	}
}
