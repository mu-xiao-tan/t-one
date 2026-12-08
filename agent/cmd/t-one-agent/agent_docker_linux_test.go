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
	"testing/synctest"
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
	helper := dockerHelper{cfg: dockerHelperConfigFile{Mode: "rootless"}, runner: neverDocker, journalPath: journal}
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

type dockerSnapshotTransport func(*http.Request) (*http.Response, error)

func (fn dockerSnapshotTransport) RoundTrip(r *http.Request) (*http.Response, error) { return fn(r) }

func TestDockerScheduledRegistryChecksDoNotBlockSnapshots(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		const targetID = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
		const observedID = "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
		const targetRef = "docker.io/library/nginx:stable"
		imageID := "sha256:" + strings.Repeat("c", 64)
		oldDigest := "sha256:" + strings.Repeat("a", 64)
		manifest := []byte(fmt.Sprintf(`{"config":{"digest":%q}}`, "sha256:"+strings.Repeat("d", 64)))
		wantDigest := fmt.Sprintf("sha256:%x", sha256.Sum256(manifest))
		status, health, platform, targetImage := "running", "healthy", runtime.GOARCH, "nginx:stable"
		calls := 0
		complete := make(chan struct{})
		helper := dockerHelper{
			cfg:         dockerHelperConfigFile{Mode: "rootfulObserve", Targets: []dockerTargetConfig{{Project: "app", Service: "web", Image: targetImage}}},
			registryCtx: t.Context(),
			runner: dockerFake(func(ctx context.Context, _, _ string, args ...string) ([]byte, error) {
				switch strings.Join(args[:2], " ") {
				case "version --format":
					return []byte("29.1.3"), nil
				case "container ls":
					if args[len(args)-1] == "label=com.docker.compose.service=web" {
						return []byte(targetID), nil
					}
					return []byte(targetID + "\n" + observedID), nil
				case "container inspect":
					if args[len(args)-1] == observedID {
						return json.Marshal(dockerContainerState{ID: observedID, Name: "/unmanaged", ImageID: imageID,
							Image: "other.example/app:stable", State: "running", Health: "none"})
					}
					return json.Marshal(dockerContainerState{ID: targetID, Name: "/app-web-1", ImageID: imageID,
						Image: "nginx@" + oldDigest, Project: "app", Service: "web", State: status, Health: health})
				case "image inspect":
					return json.Marshal(dockerImageState{ID: imageID, OS: "linux", Architecture: platform, RepoDigests: []string{"nginx@" + oldDigest}})
				case "buildx imagetools":
					ref := targetRef
					if calls == 2 {
						ref = "docker.io/library/nginx:testing"
					}
					args := strings.Join(args, " ")
					if args != "buildx imagetools inspect --raw "+ref {
						t.Errorf("检查不应访问未授权镜像：%s", args)
					}
					calls++
					if calls == 1 {
						select {
						case <-complete:
							return nil, fmt.Errorf("仓库暂不可用")
						case <-ctx.Done():
							return nil, ctx.Err()
						}
					}
					return manifest, nil
				default:
					t.Errorf("观察不应执行此指令：%v", args)
					return nil, fmt.Errorf("意外的 Docker 参数")
				}
			}),
		}
		local := dockerLocalClient{&http.Client{Transport: dockerSnapshotTransport(func(r *http.Request) (*http.Response, error) {
			recorder := httptest.NewRecorder()
			helper.ServeHTTP(recorder, r)
			return recorder.Result(), nil
		})}}
		snapshot := func(includeCandidate bool) client.DockerContainer {
			t.Helper()
			got := local.snapshot(t.Context(), dockerSnapshotOptions{candidateImage: includeCandidate})
			if got.Availability != "available" || got.Truncated || len(got.Containers) != 2 {
				t.Fatalf("快照=%+v；预期报告已配置目标和普通观察容器", got)
			}
			if other := got.Containers[1]; other.ContainerID != observedID || other.Eligibility != "unmanaged" || other.RemoteDigest != nil || other.CandidateImage != nil {
				t.Fatalf("普通观察容器不应有仓库候选：%+v", other)
			}
			row := got.Containers[0]
			if row.ContainerID != targetID || row.Status != status || row.Health != health || row.Eligibility == "eligible" {
				t.Fatalf("仓库检查不应改变当前状态或授予换版权限：%+v", row)
			}
			return row
		}
		if row := snapshot(true); row.RemoteDigest != nil || row.InstalledDigest == nil || *row.InstalledDigest != oldDigest {
			t.Fatalf("仓库响应前应立即报告当前镜像：%+v", row)
		}
		synctest.Wait()
		if calls != 1 {
			t.Fatalf("盼望一次进行中的仓库检查，实际 %d 次", calls)
		}
		status, health = "exited", "unhealthy"
		if row := snapshot(true); row.RemoteDigest != nil || row.CandidateImage != nil {
			t.Fatalf("进行中的检查不可产生候选：%+v", row)
		}
		close(complete)
		synctest.Wait()
		time.Sleep(15*time.Minute - time.Second)
		if row := snapshot(true); row.RemoteDigest != nil || row.CandidateImage != nil {
			t.Fatalf("仓库失败不应产生候选：%+v", row)
		}
		synctest.Wait()
		if calls != 1 {
			t.Fatalf("失败后未满 15 分钟不得再次检查；实际 %d 次", calls)
		}
		time.Sleep(time.Second)
		snapshot(true)
		synctest.Wait()
		if row := snapshot(false); row.RemoteDigest == nil || *row.RemoteDigest != wantDigest || row.CandidateImage != nil {
			t.Fatalf("旧 Agent 必须收到原字段，不接收候选引用：%+v", row)
		}
		if row := snapshot(true); row.CandidateImage == nil || *row.CandidateImage != targetRef || row.Image != "nginx@"+oldDigest || row.Eligibility != "unmanaged" {
			t.Fatalf("候选应使用实际查询标签，而非当前运行镜像的摘要引用：%+v", row)
		}
		platform = "unknown"
		if row := snapshot(true); row.RemoteDigest != nil || row.CandidateImage != nil {
			t.Fatalf("未知平台不应沿用候选：%+v", row)
		}
		platform = runtime.GOARCH
		imageID = "sha256:" + strings.Repeat("f", 64)
		if row := snapshot(true); row.SourceID != imageID || row.RemoteDigest != nil || row.CandidateImage != nil {
			t.Fatalf("本地镜像 ID 变化后不应沿用候选：%+v", row)
		}
		imageID = "sha256:" + strings.Repeat("c", 64)
		helper.cfg.Targets[0].Image = "nginx:testing"
		if row := snapshot(true); row.RemoteDigest != nil || row.CandidateImage != nil {
			t.Fatalf("目标标签变化后不应沿用候选：%+v", row)
		}
		synctest.Wait()
		if calls != 2 {
			t.Fatalf("键变化不得突破检查间隔；实际 %d 次", calls)
		}
		time.Sleep(15 * time.Minute)
		snapshot(true)
		synctest.Wait()
		if row := snapshot(true); calls != 3 || row.CandidateImage == nil || *row.CandidateImage != "docker.io/library/nginx:testing" {
			t.Fatalf("下次检查应按新的键返回候选：次数=%d，容器=%+v", calls, row)
		}
	})
}

func TestDockerDispatchRevalidatesScheduledDigest(t *testing.T) {
	if err := trustedDockerPath("/etc/passwd", false); err != nil {
		t.Skipf("本机没有可用于只读 Compose 检查的受保护夹具：%v", err)
	}
	synctest.Test(t, func(t *testing.T) {
		containerID := strings.Repeat("a", 64)
		imageID := "sha256:" + strings.Repeat("b", 64)
		candidateID := "sha256:" + strings.Repeat("c", 64)
		oldDigest := "sha256:" + strings.Repeat("d", 64)
		hash := strings.Repeat("f", 64)
		manifest := []byte(fmt.Sprintf(`{"config":{"digest":%q}}`, candidateID))
		initialDigest := fmt.Sprintf("sha256:%x", sha256.Sum256(manifest))
		target := dockerTargetConfig{Project: "app", Service: "web", Image: "nginx:stable", ComposeFile: "/etc/passwd", AllowUpdate: true}
		calls := 0
		slowCompose := false
		helper := dockerHelper{
			cfg:         dockerHelperConfigFile{Mode: "rootless", Targets: []dockerTargetConfig{target}},
			journalPath: filepath.Join(t.TempDir(), "journal.json"),
			registryCtx: t.Context(),
			runner: dockerFake(func(ctx context.Context, _, _ string, args ...string) ([]byte, error) {
				switch strings.Join(args[:2], " ") {
				case "version --format":
					return []byte("29.1.3"), nil
				case "info --format":
					return []byte(`["name=rootless"]`), nil
				case "container ls":
					return []byte(containerID), nil
				case "container inspect":
					return json.Marshal(dockerContainerState{ID: containerID, Name: "/web", Image: target.Image, ImageID: imageID,
						State: "running", Health: "healthy", Project: "app", Service: "web", Workdir: "/etc", Hash: hash, Oneoff: "false"})
				case "image inspect":
					return json.Marshal(dockerImageState{ID: imageID, OS: "linux", Architecture: runtime.GOARCH, RepoDigests: []string{"nginx@" + oldDigest}})
				case "compose --ansi":
					if slowCompose {
						<-ctx.Done()
						return nil, ctx.Err()
					}
					switch args[len(args)-1] {
					case "web":
						return []byte(`{"services":{"web":{"image":"nginx:stable"}}}`), nil
					case "--hash=web":
						return []byte("web " + hash), nil
					}
				case "buildx imagetools":
					calls++
					return manifest, nil
				}
				t.Errorf("候选变化后不得拉取或替换容器：%v", args)
				return nil, fmt.Errorf("意外的 Docker 参数")
			}),
		}
		helper.snapshot(t.Context(), dockerSnapshotOptions{true, true})
		synctest.Wait()
		got := helper.snapshot(t.Context(), dockerSnapshotOptions{true, true})
		if len(got.Containers) != 1 || got.Containers[0].Eligibility != "eligible" || got.Containers[0].RemoteDigest == nil || *got.Containers[0].RemoteDigest != initialDigest || calls != 1 {
			t.Fatalf("本机应先报告一个缓存中的可更新候选：次数=%d，快照=%+v", calls, got)
		}
		slowCompose = true
		pending := helper.snapshot(t.Context(), dockerSnapshotOptions{true, true})
		if len(pending.Containers) != 1 || pending.Containers[0].Eligibility != "digestUnavailable" ||
			pending.Containers[0].ContainerID != containerID || pending.Containers[0].SourceID != imageID {
			t.Fatalf("Compose 校验超时不得丢失已确认目标或永久拒绝更新：%+v", pending)
		}
		slowCompose = false
		manifest = []byte(fmt.Sprintf(`{"config":{"digest":%q}}`, "sha256:"+strings.Repeat("e", 64)))
		job := client.DockerJob{ID: "6810b36b-0f3d-4197-a932-67ac1c99fc95", Target: got.Containers[0].Target,
			ContainerID: containerID, SourceID: imageID, Digest: initialDigest, Deadline: time.Now().Add(time.Minute)}
		result, err := helper.execute(job)
		if err != nil || calls != 2 || result.Status != "failed" || result.Reason == nil || *result.Reason != "preconditionChanged" {
			t.Fatalf("任务必须重新检查仓库并拒绝已变化的摘要：次数=%d，状态=%+v，错误=%v", calls, result, err)
		}
	})
}

func TestDockerLocalClientKeepsCompleteNegotiatedSnapshot(t *testing.T) {
	const limit = 24 << 10
	var body []byte
	local := dockerLocalClient{&http.Client{Transport: dockerSnapshotTransport(func(_ *http.Request) (*http.Response, error) {
		recorder := httptest.NewRecorder()
		_, err := recorder.Write(body)
		return recorder.Result(), err
	})}}
	image := strings.Repeat("a", 248) + ":stable"
	ref := "docker.io/library/" + image
	digest := "sha256:" + strings.Repeat("b", 64)
	name := strings.Repeat("n", 96)
	checkedAt := time.Date(2026, 12, 8, 12, 0, 0, 0, time.UTC)
	rows := make([]client.DockerContainer, 16)
	for i := range rows {
		id := fmt.Sprintf("%064x", i)
		rows[i] = client.DockerContainer{Target: id, ContainerID: id, Name: name, Project: &name, Service: &name,
			Image: image, SourceID: digest, Status: "running", Health: "healthy", Eligibility: "eligible",
			InstalledDigest: &digest, RemoteDigest: &digest, CandidateImage: &ref}
		rows[i].ImageCheck = &client.DockerImageCheck{Status: "different", CheckedAt: &checkedAt}
	}
	var err error
	body, err = json.Marshal(client.DockerSnapshot{Availability: "available", Containers: rows})
	if err != nil || len(body) <= 16<<10 || len(body) > limit {
		t.Fatalf("预期快照大小介于 16 KiB 与 24 KiB 之间，实际 %d 字节，错误=%v", len(body), err)
	}
	if got := local.snapshot(t.Context(), dockerSnapshotOptions{true, true}); got.Availability != "available" || len(got.Containers) != 16 {
		t.Fatalf("应接收完整快照，实际状态=%s、条数=%d", got.Availability, len(got.Containers))
	}
	body = append(body, strings.Repeat(" ", limit-len(body)+1)...)
	if got := local.snapshot(t.Context(), dockerSnapshotOptions{true, true}); got.Availability != "unavailable" || len(got.Containers) != 0 {
		t.Fatalf("超过 24 KiB 的快照应拒绝，实际状态=%s、条数=%d", got.Availability, len(got.Containers))
	}
}
