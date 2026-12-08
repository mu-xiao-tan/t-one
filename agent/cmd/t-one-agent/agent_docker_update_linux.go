package main

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const dockerReceiptLimit = 24

type dockerSwitch struct {
	Job        client.DockerJob
	Config     string
	OldRef     string
	NewImageID string
}

type dockerReceipt struct {
	Job    client.DockerJob
	Result client.DockerResult
}

type dockerJournal struct {
	Active   *dockerSwitch
	Receipts []dockerReceipt
}

func (h *dockerHelper) loadJournal() (dockerJournal, error) {
	j, err := readJSON[dockerJournal](h.journalPath)
	if errors.Is(err, os.ErrNotExist) {
		return dockerJournal{}, nil
	}
	return j, err
}

func (h *dockerHelper) storeJournal(j dockerJournal) error {
	return writeJSON(h.journalPath, j, -1, 0600)
}

func dockerResult(id, status, reason string) client.DockerResult {
	r := client.DockerResult{ID: id, Status: status}
	if reason != "" {
		r.Reason = &reason
	}
	return r
}

func (h *dockerHelper) finish(j *dockerJournal, job client.DockerJob, result client.DockerResult) (client.DockerResult, error) {
	j.Active = nil
	if len(j.Receipts) >= dockerReceiptLimit {
		j.Receipts = j.Receipts[len(j.Receipts)-dockerReceiptLimit+1:]
	}
	j.Receipts = append(j.Receipts, dockerReceipt{job, result})
	return result, h.storeJournal(*j)
}

func (h *dockerHelper) execute(job client.DockerJob) (client.DockerResult, error) {
	j, err := h.loadJournal()
	if err != nil {
		return client.DockerResult{}, err
	}
	if j.Active != nil {
		// 只恢复已记录的本机操作，不从新请求重建中断前的状态。
		if err := h.recover(context.Background()); err != nil {
			return client.DockerResult{}, err
		}
		j, err = h.loadJournal()
		if err != nil {
			return client.DockerResult{}, err
		}
	}
	for _, receipt := range j.Receipts {
		if receipt.Job.ID == job.ID {
			if receipt.Job.Target != job.Target || receipt.Job.ContainerID != job.ContainerID || receipt.Job.SourceID != job.SourceID || receipt.Job.Digest != job.Digest || !receipt.Job.Deadline.Equal(job.Deadline) {
				return client.DockerResult{}, errors.New("Docker 任务重放与原许可不符")
			}
			return receipt.Result, nil
		}
	}
	finish := func(status, reason string) (client.DockerResult, error) {
		return h.finish(&j, job, dockerResult(job.ID, status, reason))
	}
	if now := time.Now(); !now.Before(job.Deadline) || job.Deadline.After(now.Add(11*time.Minute)) {
		return finish("expired", "expired")
	}
	target, ok := h.configured(job.Target)
	if !ok || !target.AllowUpdate || !h.allowsUpdates() {
		return finish("failed", "preconditionChanged")
	}
	ctx, cancel := context.WithDeadline(context.Background(), job.Deadline)
	defer cancel()
	if !h.matchesEngine(ctx) {
		return finish("failed", "preconditionChanged")
	}
	state, err := h.serviceState(ctx, target)
	if err != nil || state.ID != job.ContainerID || state.ImageID != job.SourceID || state.State != "running" || state.Health != "healthy" || !h.validCompose(ctx, target, state) {
		return finish("failed", "preconditionChanged")
	}
	oldImage, err := h.inspectImage(ctx, state.ImageID)
	if err != nil || oldImage.OS != "linux" || oldImage.Architecture != runtime.GOARCH {
		return finish("failed", "preconditionChanged")
	}
	candidate, err := h.remoteCandidate(ctx, target.Image, oldImage.Architecture)
	repository := imageRepository(target.Image)
	if err != nil || candidate.Digest != job.Digest || dockerCandidateInstalled(candidate, oldImage, repository) {
		return finish("failed", "preconditionChanged")
	}
	newRef := repository + "@" + candidate.Digest
	if _, err := h.runner.run(ctx, "", "", "image", "pull", "--quiet", "--platform", "linux/"+oldImage.Architecture, newRef); err != nil {
		if ctx.Err() != nil {
			return finish("expired", "expired")
		}
		return finish("failed", "pullFailed")
	}
	image, err := h.inspectImage(ctx, newRef)
	if err != nil || !dockerCandidateInstalled(candidate, image, repository) || image.ID == job.SourceID || image.OS != oldImage.OS || image.Architecture != oldImage.Architecture {
		if ctx.Err() != nil {
			return finish("expired", "expired")
		}
		return finish("failed", "pullFailed")
	}
	// 用可本地解析且不可变的旧 repo 摘要；没有可验证回退镜像时禁止切换。
	oldDigest := installedDockerDigest(oldImage, repository, "")
	if oldDigest == "" {
		return finish("failed", "preconditionChanged")
	}
	oldRef := repository + "@" + oldDigest
	if pinned, err := h.inspectImage(ctx, oldRef); err != nil || pinned.ID != job.SourceID {
		return finish("failed", "preconditionChanged")
	}
	state, err = h.serviceState(ctx, target)
	if err != nil || state.ID != job.ContainerID || state.ImageID != job.SourceID || state.State != "running" || state.Health != "healthy" || !h.validCompose(ctx, target, state) {
		return finish("failed", "preconditionChanged")
	}
	cfg, err := dockerComposeFingerprint(target)
	if err != nil {
		return finish("failed", "preconditionChanged")
	}
	if ctx.Err() != nil || time.Until(job.Deadline) < time.Second {
		return finish("expired", "expired")
	}
	j.Active = &dockerSwitch{Job: job, Config: cfg, OldRef: oldRef, NewImageID: image.ID}
	if err := h.storeJournal(j); err != nil {
		return client.DockerResult{}, err
	}
	if time.Now().Before(job.Deadline) {
		if changed := h.recreate(target, newRef, image.ID, job.ContainerID, cfg, job.Deadline); changed {
			return finish("succeeded", "")
		}
	} else {
		return finish("expired", "expired")
	}
	return h.rollback(&j, target)
}

func (h *dockerHelper) serviceState(ctx context.Context, target dockerTargetConfig) (dockerContainerState, error) {
	ids, err := h.serviceIDs(ctx, target)
	if err != nil {
		return dockerContainerState{}, err
	}
	if len(ids) != 1 {
		return dockerContainerState{}, errors.New("Compose 目标必须只有一个容器")
	}
	state, err := h.inspectContainer(ctx, ids[0])
	if err != nil {
		return state, err
	}
	if state.Project != target.Project || state.Service != target.Service || !strings.EqualFold(state.Oneoff, "false") || state.Workdir != filepath.Dir(target.ComposeFile) {
		return state, errors.New("容器不属于指定本机 Compose 项目")
	}
	return state, nil
}

func dockerComposeFingerprint(target dockerTargetConfig) (string, error) {
	if target.ComposeSHA256 != "" {
		data, err := readSystemDockerComposeFile(target.ComposeFile)
		if err != nil {
			return "", err
		}
		sum := sha256.Sum256(data)
		if fmt.Sprintf("%x", sum[:]) != target.ComposeSHA256 {
			return "", errors.New("Compose 文件已变更，须重新授权")
		}
		return target.ComposeSHA256, nil
	}
	if err := trustedDockerPath(target.ComposeFile, false); err != nil {
		return "", err
	}
	file, err := os.Open(target.ComposeFile)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	n, err := io.Copy(hash, io.LimitReader(file, dockerOutputLimit+1))
	if err != nil || n > dockerOutputLimit {
		return "", errors.New("Compose 文件超过限制或读取失败")
	}
	return fmt.Sprintf("%x", hash.Sum(nil)), nil
}

func (h *dockerHelper) compose(ctx context.Context, target dockerTargetConfig, image string, arguments ...string) ([]byte, error) {
	if h.cfg.Mode == dockerSystemMode && target.ComposeSHA256 != "" {
		payload, err := approvedSystemDockerCompose(target, image)
		if err != nil {
			return nil, err
		}
		dir := filepath.Dir(target.ComposeFile)
		args := []string{"compose", "--ansi", "never", "--project-directory", dir, "--project-name", target.Project, "--env-file", "/dev/null", "--file", "-"}
		return h.runner.run(ctx, "", payload, append(args, arguments...)...)
	}
	if err := trustedDockerPath(target.ComposeFile, false); err != nil {
		return nil, err
	}
	if h.cfg.Mode == dockerSystemMode {
		if err := validateSystemDockerComposeFile(target.ComposeFile); err != nil {
			return nil, err
		}
	}
	dir := filepath.Dir(target.ComposeFile)
	args := []string{"compose", "--ansi", "never", "--project-directory", dir, "--project-name", target.Project, "--file", target.ComposeFile}
	stdin := ""
	if image != "" {
		// 内容仅包含本机允许的服务与已验证的本地仓库摘要；不用 shell 或远端提供的配置。
		args = append(args, "--file", "-")
		stdin = fmt.Sprintf("services:\n  %q:\n    image: %q\n", target.Service, image)
	}
	return h.runner.run(ctx, dir, stdin, append(args, arguments...)...)
}

func (h *dockerHelper) validCompose(ctx context.Context, target dockerTargetConfig, state dockerContainerState) bool {
	if !strings.EqualFold(state.Oneoff, "false") || state.Workdir != filepath.Dir(target.ComposeFile) || !dockerHex.MatchString(state.Hash) {
		return false
	}
	var model struct {
		Services map[string]struct {
			Image       string
			Platform    string
			Build       json.RawMessage
			Privileged  bool
			Profiles    []string
			Scale       int
			Deploy      struct{ Replicas int }
			PostStart   []json.RawMessage `json:"post_start"`
			PreStop     []json.RawMessage `json:"pre_stop"`
			Volumes     []struct{ Type string }
			Provider    json.RawMessage
			Healthcheck *struct {
				Disable bool
				Test    []string
			}
		}
	}
	data, err := h.compose(ctx, target, "", "config", "--format", "json", "--", target.Service)
	if err != nil || json.Unmarshal(data, &model) != nil {
		return false
	}
	svc, ok := model.Services[target.Service]
	for _, volume := range svc.Volumes {
		if volume.Type == "image" {
			return false
		} // 镜像卷可能触发与目标镜像无关的拉取。
	}
	if !ok || !dockerTagged.MatchString(svc.Image) || taggedImage(svc.Image) != taggedImage(target.Image) || svc.Platform != "" || len(svc.Build) != 0 || svc.Privileged ||
		len(svc.Profiles) != 0 || svc.Scale > 1 || svc.Deploy.Replicas > 1 || len(svc.PostStart) > 0 || len(svc.PreStop) > 0 || len(svc.Provider) != 0 ||
		(svc.Healthcheck != nil && (svc.Healthcheck.Disable || (len(svc.Healthcheck.Test) > 0 && svc.Healthcheck.Test[0] == "NONE"))) {
		return false
	}
	// 只有与运行容器相同的已渲染服务配置才可重建。已自动更新的容器运行于同仓库的 pin。
	runningRef := ""
	if _, digest, pinned := strings.Cut(state.Image, "@"); pinned {
		if !dockerDigest.MatchString(digest) || imageRepository(state.Image) != imageRepository(target.Image) {
			return false
		}
		runningRef = state.Image
	} else if !dockerTagged.MatchString(state.Image) || taggedImage(state.Image) != taggedImage(target.Image) {
		return false
	}
	data, err = h.compose(ctx, target, runningRef, "config", "--hash="+target.Service)
	fields := strings.Fields(string(data))
	return err == nil && len(fields) == 2 && fields[0] == target.Service && fields[1] == state.Hash
}

func (h *dockerHelper) recreate(target dockerTargetConfig, ref, imageID, previousID, expectedConfig string, startBefore time.Time) bool {
	cfg, err := dockerComposeFingerprint(target)
	if err != nil || cfg != expectedConfig || (!startBefore.IsZero() && !time.Now().Before(startBefore)) {
		return false
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	_, _ = h.compose(ctx, target, ref, "up", "--detach", "--no-deps", "--no-build", "--pull", "never", "--force-recreate", "--wait", "--wait-timeout", "120", "--", target.Service)
	// 即使 CLI 超时或退出非零，也只根据 Docker 的最终镜像、实例和健康状态定结论。
	check, stop := context.WithTimeout(context.Background(), 10*time.Second)
	defer stop()
	state, err := h.serviceState(check, target)
	return err == nil && state.ID != previousID && state.ImageID == imageID && state.State == "running" && state.Health == "healthy"
}

func (h *dockerHelper) recover(ctx context.Context) error {
	j, err := h.loadJournal()
	if err != nil || j.Active == nil {
		return err
	}
	target, ok := h.configured(j.Active.Job.Target)
	if !ok || !target.AllowUpdate || !h.allowsUpdates() {
		return errors.New("Docker 助手等待管理员恢复中断的更新；保留原本机预写日志")
	}
	check, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if !h.matchesEngine(check) {
		return errors.New("无法恢复中断的 Docker 更新；授权的 Docker Engine 不可用")
	}
	state, inspectErr := h.serviceState(check, target)
	job := j.Active.Job
	if inspectErr == nil && state.ID != job.ContainerID && state.ImageID == j.Active.NewImageID && state.State == "running" && state.Health == "healthy" {
		_, err = h.finish(&j, job, dockerResult(job.ID, "succeeded", ""))
		return err
	}
	_, err = h.rollback(&j, target)
	return err
}

func (h *dockerHelper) rollback(j *dockerJournal, target dockerTargetConfig) (client.DockerResult, error) {
	entry := j.Active
	job := entry.Job
	check, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	oldImage, oldErr := h.inspectImage(check, entry.OldRef)
	current, err := h.serviceState(check, target)
	if err == nil && current.ImageID == job.SourceID && current.State == "running" && current.Health == "healthy" {
		if current.ID == job.ContainerID {
			return h.finish(j, job, dockerResult(job.ID, "failed", "recreateFailed"))
		}
		return h.finish(j, job, dockerResult(job.ID, "rolledBack", "healthFailed"))
	}
	// 不覆盖操作员独立部署的新镜像或扩缩容；保留故障证据供人工处理。
	if oldErr == nil && oldImage.ID == job.SourceID {
		if err != nil {
			// Compose 可能已移除旧容器、但没有成功创建新实例；只有确认零实例时才尝试恢复。
			ids, listErr := h.serviceIDs(check, target)
			if listErr == nil && len(ids) == 0 && h.recreate(target, entry.OldRef, job.SourceID, "", entry.Config, time.Time{}) {
				return h.finish(j, job, dockerResult(job.ID, "rolledBack", "healthFailed"))
			}
		} else if (current.ImageID == entry.NewImageID || current.ImageID == job.SourceID) &&
			h.recreate(target, entry.OldRef, job.SourceID, current.ID, entry.Config, time.Time{}) {
			return h.finish(j, job, dockerResult(job.ID, "rolledBack", "healthFailed"))
		}
	}
	return h.finish(j, job, dockerResult(job.ID, "failed", "rollbackFailed"))
}
