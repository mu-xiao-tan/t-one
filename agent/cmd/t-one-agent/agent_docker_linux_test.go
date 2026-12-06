package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

type dockerFake func(context.Context, string, string, ...string) ([]byte, error)

func (fn dockerFake) run(ctx context.Context, dir, stdin string, args ...string) ([]byte, error) {
	return fn(ctx, dir, stdin, args...)
}

func TestDockerRegistryDetectionVerifiesPlatformManifestWithoutPull(t *testing.T) {
	config := "sha256:" + strings.Repeat("c", 64)
	raw := []byte(fmt.Sprintf(`{"schemaVersion":2,"config":{"digest":%q}}`, config))
	digest := fmt.Sprintf("sha256:%x", sha256.Sum256(raw))
	arch := runtime.GOARCH
	for _, tampered := range []bool{false, true} {
		calls := 0
		helper := dockerHelper{runner: dockerFake(func(_ context.Context, _, _ string, args ...string) ([]byte, error) {
			calls++
			switch strings.Join(args, " ") {
			case "buildx imagetools inspect --raw docker.io/library/nginx:stable":
				return []byte(fmt.Sprintf(`{"manifests":[{"digest":%q,"platform":{"os":"linux","architecture":%q}},{"digest":%q,"platform":{"os":"windows","architecture":%q}}]}`,
					digest, arch, "sha256:"+strings.Repeat("b", 64), arch)), nil
			case "buildx imagetools inspect --raw docker.io/library/nginx@" + digest:
				if tampered {
					return append(append([]byte(nil), raw...), ' '), nil
				}
				return raw, nil
			default:
				t.Fatalf("检测时发出了意外指令：%v", args)
				return nil, nil
			}
		})}
		candidate, err := helper.remoteCandidate(context.Background(), "nginx:stable", arch)
		if calls != 2 || (tampered && err == nil) || (!tampered && (err != nil || candidate.Digest != digest || candidate.ImageID != config)) {
			t.Fatalf("tampered=%t calls=%d candidate=%+v error=%v", tampered, calls, candidate, err)
		}
	}
}

func TestDockerHelperRejectsRemoteCommandsAndStaleJobReplays(t *testing.T) {
	journal := filepath.Join(t.TempDir(), "journal.json")
	neverDocker := dockerFake(func(_ context.Context, _, _ string, args ...string) ([]byte, error) {
		t.Fatalf("未知、过期任务或重放不应调用 Docker：%v", args)
		return nil, nil
	})
	helper := dockerHelper{runner: neverDocker, journalPath: journal}
	request := func(body string) *httptest.ResponseRecorder {
		t.Helper()
		result := httptest.NewRecorder()
		helper.ServeHTTP(result, httptest.NewRequest(http.MethodPost, "/v1/update", strings.NewReader(body)))
		return result
	}
	job := client.DockerJob{ID: "3032c231-af21-4bcc-a2b9-48bb470a1958", Target: strings.Repeat("a", 64), ContainerID: strings.Repeat("b", 64),
		SourceID: "sha256:" + strings.Repeat("c", 64), Digest: "sha256:" + strings.Repeat("d", 64), Deadline: time.Now().Add(time.Minute).UTC()}
	encode := func(job client.DockerJob) string {
		t.Helper()
		body, err := json.Marshal(job)
		if err != nil {
			t.Fatal(err)
		}
		return string(body)
	}
	if rejected := request(strings.TrimSuffix(encode(job), "}") + `,"command":"docker run"}`); rejected.Code != 400 {
		t.Fatalf("未知字段未拒绝：HTTP %d", rejected.Code)
	}
	first := request(encode(job))
	if first.Code != 200 || !strings.Contains(first.Body.String(), `"reason":"preconditionChanged"`) {
		t.Fatalf("未允许的目标没有被拒绝：%d %s", first.Code, first.Body)
	}
	restarted := dockerHelper{runner: neverDocker, journalPath: journal}
	out, err := restarted.execute(job)
	if err != nil || out.Status != "failed" || out.Reason == nil || *out.Reason != "preconditionChanged" {
		t.Fatalf("重启后没有重放原回执：%+v %v", out, err)
	}
	job.Digest = "sha256:" + strings.Repeat("e", 64)
	if _, err := restarted.execute(job); err == nil {
		t.Fatal("修改原任务摘要的重放未拒绝")
	}
	job.ID = "664e0a5e-219b-46ea-973f-b4e83b3e26f9"
	job.Deadline = time.Now().Add(-time.Second)
	out, err = restarted.execute(job)
	if err != nil || out.Status != "expired" {
		t.Fatalf("窗口外的任务未过期：%+v %v", out, err)
	}
}

func TestDockerRecoveryConfirmsNewOrPreviousImageInsteadOfJustMatchingPull(t *testing.T) {
	const oldContainer = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	const replaced = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
	oldImage := "sha256:" + strings.Repeat("c", 64)
	newImage := "sha256:" + strings.Repeat("d", 64)
	target := dockerTargetConfig{Project: "app", Service: "web", ComposeFile: "/etc/t-one-agent-docker/demo/compose.yaml", Image: "nginx:stable", AllowUpdate: true}
	for _, tc := range []struct{ name, container, image, want, reason string }{
		{"new instance healthy", replaced, newImage, "succeeded", ""},
		{"same old instance healthy", oldContainer, oldImage, "failed", "recreateFailed"},
		{"old image on recreated instance healthy", replaced, oldImage, "rolledBack", "healthFailed"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			job := client.DockerJob{ID: "6810b36b-0f3d-4197-a932-67ac1c99fc95", Target: dockerTargetKey(target), ContainerID: oldContainer,
				SourceID: oldImage, Digest: "sha256:" + strings.Repeat("f", 64), Deadline: time.Now().Add(-time.Minute)}
			helper := dockerHelper{cfg: dockerHelperConfigFile{Mode: "rootless", Targets: []dockerTargetConfig{target}},
				journalPath: filepath.Join(t.TempDir(), "journal.json"),
				runner: dockerFake(func(_ context.Context, _, _ string, args ...string) ([]byte, error) {
					switch strings.Join(args[:2], " ") {
					case "info --format":
						return []byte(`["name=rootless"]`), nil
					case "container ls":
						return []byte(tc.container), nil
					case "container inspect":
						return json.Marshal(dockerContainerState{ID: tc.container, ImageID: tc.image, State: "running", Health: "healthy", Project: "app", Service: "web",
							Workdir: filepath.Dir(target.ComposeFile), Oneoff: "False"})
					case "image inspect":
						return json.Marshal(dockerImageState{ID: oldImage})
					default:
						t.Fatalf("恢复中发出了意外指令：%v", args)
						return nil, nil
					}
				}),
			}
			if err := helper.storeJournal(dockerJournal{Active: &dockerSwitch{Job: job, NewImageID: newImage, OldRef: "docker.io/library/nginx@" + oldImage}}); err != nil {
				t.Fatal(err)
			}
			if err := helper.recover(context.Background()); err != nil {
				t.Fatal(err)
			}
			got, err := helper.execute(job)
			if err != nil || got.Status != tc.want || (tc.reason == "" && got.Reason != nil) || (tc.reason != "" && (got.Reason == nil || *got.Reason != tc.reason)) {
				t.Fatalf("状态=%+v，错误=%v；期待状态=%s，原因=%s", got, err, tc.want, tc.reason)
			}
		})
	}
}

func TestDockerHelperRejectsUnknownHTTPPaths(t *testing.T) {
	helper := dockerHelper{}
	response := httptest.NewRecorder()
	helper.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/v1/exec", nil))
	if response.Code != http.StatusNotFound {
		body, _ := io.ReadAll(response.Result().Body)
		t.Fatalf("未拒绝未声明路由：%d %s", response.Code, body)
	}
}
