package main

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"runtime"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const dockerInspectFormat = `{"id":{{json .ID}},"imageId":{{json .Image}},"name":{{json .Name}},"image":{{json .Config.Image}},"state":{{json .State.Status}},"health":{{if .State.Health}}{{json .State.Health.Status}}{{else}}"none"{{end}},"project":{{json (index .Config.Labels "com.docker.compose.project")}},"service":{{json (index .Config.Labels "com.docker.compose.service")}},"oneoff":{{json (index .Config.Labels "com.docker.compose.oneoff")}},"workdir":{{json (index .Config.Labels "com.docker.compose.project.working_dir")}},"hash":{{json (index .Config.Labels "com.docker.compose.config-hash")}}}`

type dockerContainerState struct {
	ID, ImageID, Name, Image, State, Health, Project, Service, Oneoff, Workdir, Hash string
}

type dockerImageState struct {
	ID, OS, Architecture string
	RepoDigests          []string
}

type dockerManifest struct {
	Config    struct{ Digest string } `json:"config"`
	Manifests []struct {
		Digest   string `json:"digest"`
		Platform struct{ OS, Architecture, Variant string }
	} `json:"manifests"`
}

const dockerRegistryInterval = 15 * time.Minute

type dockerCandidate struct{ Digest, ImageID, Reference string }

type dockerRegistryKey struct{ imageID, os, architecture, targetImage string }
type dockerObservedRef struct{ ref, arch string }

type dockerRegistryCheck struct {
	key       dockerRegistryKey
	next      time.Time
	checking  bool
	checkedAt time.Time
	candidate *dockerCandidate
}

func dockerTargetKey(target dockerTargetConfig) string {
	// 更换本机部署路径或镜像授权后，旧看板策略和任务不适用。
	identity := target.Project + "\x00" + target.Service + "\x00" + target.ComposeFile + "\x00" + taggedImage(target.Image)
	if target.ComposeSHA256 != "" {
		identity += "\x00" + target.ComposeSHA256
	}
	digest := sha256.Sum256([]byte(identity))
	return hex.EncodeToString(digest[:])
}

func (h *dockerHelper) configured(key string) (dockerTargetConfig, bool) {
	for _, target := range h.cfg.Targets {
		if dockerTargetKey(target) == key {
			return target, true
		}
	}
	return dockerTargetConfig{}, false
}

func (h *dockerHelper) inspectContainer(ctx context.Context, id string) (dockerContainerState, error) {
	var state dockerContainerState
	if !dockerHex.MatchString(id) {
		return state, errors.New("容器 ID 无效")
	}
	data, err := h.runner.run(ctx, "", "", "container", "inspect", "--format", dockerInspectFormat, id)
	if err != nil {
		return state, err
	}
	if err := json.Unmarshal(data, &state); err != nil {
		return state, err
	}
	if state.ID != id || !dockerDigest.MatchString(state.ImageID) {
		return state, errors.New("容器的镜像身份无效")
	}
	return state, nil
}

func (h *dockerHelper) inspectImage(ctx context.Context, ref string) (dockerImageState, error) {
	var image dockerImageState
	const format = `{"id":{{json .ID}},"os":{{json .Os}},"architecture":{{json .Architecture}},"repoDigests":{{json .RepoDigests}}}`
	data, err := h.runner.run(ctx, "", "", "image", "inspect", "--format", format, ref)
	if err != nil {
		return image, err
	}
	if err := json.Unmarshal(data, &image); err != nil {
		return image, err
	}
	if !dockerDigest.MatchString(image.ID) {
		return image, errors.New("镜像 ID 不可验证")
	}
	return image, nil
}

func imageRepository(image string) string {
	if at := strings.IndexByte(image, '@'); at >= 0 {
		image = image[:at]
	}
	if colon := strings.LastIndexByte(image, ':'); colon > strings.LastIndexByte(image, '/') {
		image = image[:colon]
	}
	first, _, hasPath := strings.Cut(image, "/")
	if !hasPath {
		return "docker.io/library/" + image
	}
	if !strings.ContainsAny(first, ".:") && first != "localhost" {
		return "docker.io/" + image
	}
	if first == "index.docker.io" {
		image = "docker.io" + image[len(first):]
	}
	if strings.HasPrefix(image, "docker.io/") && strings.Count(image, "/") == 1 {
		return "docker.io/library/" + image[len("docker.io/"):]
	}
	return image
}

func taggedImage(image string) string {
	return imageRepository(image) + image[strings.LastIndexByte(image, ':'):]
}

func installedDockerDigest(image dockerImageState, repository, preferred string) string {
	result := ""
	for _, ref := range image.RepoDigests {
		_, digest, ok := strings.Cut(ref, "@")
		if !ok || imageRepository(ref) != repository || !dockerDigest.MatchString(digest) {
			continue
		}
		if digest == preferred {
			return digest
		}
		if result == "" {
			result = digest
		}
	}
	return result
}

func dockerCandidateInstalled(candidate dockerCandidate, image dockerImageState, repository string) bool {
	if candidate.ImageID != "" {
		return candidate.ImageID == image.ID
	}
	// Engine 返回清单摘要而非配置 ID。只比较同仓库的已安装摘要。
	return installedDockerDigest(image, repository, candidate.Digest) == candidate.Digest
}

func (h *dockerHelper) remoteCandidate(ctx context.Context, image, arch string) (dockerCandidate, error) {
	if h.cfg.Mode == dockerSystemMode || h.observeOnly {
		return dockerEngineCandidate(ctx, h.cfg.Socket, taggedImage(image), arch)
	}
	ctx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	ref := taggedImage(image)
	raw, err := h.runner.run(ctx, "", "", "buildx", "imagetools", "inspect", "--raw", ref)
	if err != nil {
		return dockerCandidate{}, err
	}
	var descriptor dockerManifest
	if err := json.Unmarshal(raw, &descriptor); err != nil {
		return dockerCandidate{}, err
	}
	digest := fmt.Sprintf("sha256:%x", sha256.Sum256(raw))
	if len(descriptor.Manifests) > 0 {
		digest = ""
		for _, manifest := range descriptor.Manifests {
			if manifest.Platform.OS != "linux" || manifest.Platform.Architecture != arch || (manifest.Platform.Variant != "" && !(arch == "arm64" && manifest.Platform.Variant == "v8")) {
				continue
			}
			if digest != "" {
				return dockerCandidate{}, errors.New("镜像索引中的平台不唯一")
			}
			digest = manifest.Digest
		}
		if !dockerDigest.MatchString(digest) {
			return dockerCandidate{}, errors.New("注册表未提供唯一的平台镜像摘要")
		}
		raw, err = h.runner.run(ctx, "", "", "buildx", "imagetools", "inspect", "--raw", imageRepository(image)+"@"+digest)
		if err != nil {
			return dockerCandidate{}, err
		}
		if fmt.Sprintf("sha256:%x", sha256.Sum256(raw)) != digest {
			return dockerCandidate{}, errors.New("注册表返回的镜像清单摘要不匹配")
		}
		descriptor = dockerManifest{}
		if err := json.Unmarshal(raw, &descriptor); err != nil {
			return dockerCandidate{}, err
		}
	}
	if !dockerDigest.MatchString(descriptor.Config.Digest) {
		return dockerCandidate{}, errors.New("注册表未返回可验证的镜像配置摘要")
	}
	return dockerCandidate{Digest: digest, ImageID: descriptor.Config.Digest, Reference: ref}, nil
}

func (h *dockerHelper) scheduledCandidate(index int, image dockerImageState, targetImage string) (dockerCandidate, time.Time) {
	key := dockerRegistryKey{image.ID, image.OS, image.Architecture, targetImage}
	h.registryMu.Lock()
	defer h.registryMu.Unlock()
	check := &h.registry[index]
	now := time.Now()
	if !check.checking && !now.Before(check.next) && h.registryCtx.Err() == nil {
		// 镜像变化不能借用旧结果，也不能跳过本机配置项的检查间隔。
		*check = dockerRegistryCheck{key: key}
		h.startRegistryCheck(check, now, func(ctx context.Context) (dockerCandidate, error) {
			return h.remoteCandidate(ctx, key.targetImage, key.architecture)
		})
	}
	if check.key != key {
		return dockerCandidate{}, time.Time{}
	}
	return registryResult(check)
}

// 调用者持有 registryMu；仓库超时不阻塞容器状态快照。
func (h *dockerHelper) startRegistryCheck(check *dockerRegistryCheck, now time.Time, lookup func(context.Context) (dockerCandidate, error)) {
	check.checking, check.next = true, now.Add(dockerRegistryInterval)
	go func() {
		candidate, err := lookup(h.registryCtx)
		h.registryMu.Lock()
		defer h.registryMu.Unlock()
		if err == nil {
			check.candidate = &candidate
		} else {
			check.candidate = nil
		}
		check.checkedAt = time.Now().UTC()
		check.checking = false
	}()
}

func registryResult(check *dockerRegistryCheck) (dockerCandidate, time.Time) {
	if check.candidate != nil {
		return *check.candidate, check.checkedAt
	}
	return dockerCandidate{}, check.checkedAt
}

func observedDockerRef(ref string) string {
	if strings.Contains(ref, "@") || dockerHex.MatchString(ref) || dockerDigest.MatchString(ref) {
		return ""
	}
	if strings.LastIndexByte(ref, ':') <= strings.LastIndexByte(ref, '/') {
		ref += ":latest"
	}
	if !dockerTagged.MatchString(ref) {
		return ""
	}
	return taggedImage(ref)
}

func (h *dockerHelper) inspectObservedRegistry(key dockerObservedRef) (dockerCandidate, time.Time) {
	h.registryMu.Lock()
	defer h.registryMu.Unlock()
	if h.observed == nil {
		h.observed = make(map[dockerObservedRef]*dockerRegistryCheck, dockerMaxRows)
	}
	check := h.observed[key]
	if check == nil {
		// 保留仍在执行的旧检查，避免容器快速变动时无限增加后台请求。
		if len(h.observed) >= 2*dockerMaxRows {
			return dockerCandidate{}, time.Time{}
		}
		check = &dockerRegistryCheck{}
		h.observed[key] = check
	}
	now := time.Now()
	if !check.checking && !now.Before(check.next) && h.registryCtx.Err() == nil {
		h.startRegistryCheck(check, now, func(ctx context.Context) (dockerCandidate, error) {
			if h.cfg.Mode == "rootless" {
				return h.remoteCandidate(ctx, key.ref, key.arch)
			}
			return dockerEngineCandidate(ctx, h.cfg.Socket, key.ref, key.arch)
		})
	}
	return registryResult(check)
}

func (h *dockerHelper) pruneObservedRegistry(seen map[dockerObservedRef]bool) {
	h.registryMu.Lock()
	defer h.registryMu.Unlock()
	for key, check := range h.observed {
		if !seen[key] && !check.checking {
			delete(h.observed, key)
		}
	}
}

func applyDockerImageCheck(row *client.DockerContainer, image dockerImageState, ref string, candidate dockerCandidate, checkedAt time.Time, options dockerSnapshotOptions) {
	repository := imageRepository(ref)
	installed := installedDockerDigest(image, repository, candidate.Digest)
	if installed != "" {
		row.InstalledDigest = &installed
	}
	if candidate.Digest != "" {
		row.RemoteDigest = &candidate.Digest
		if options.candidateImage {
			row.CandidateImage = &candidate.Reference
		}
	}
	if !options.imageCheck {
		return
	}
	check := client.DockerImageCheck{Status: "pending"}
	if !checkedAt.IsZero() {
		check.CheckedAt = &checkedAt
		switch {
		case candidate.Digest == "":
			check.Status = "failed"
		case dockerCandidateInstalled(candidate, image, repository):
			check.Status = "current"
		case candidate.ImageID == "" && installed == "":
			check.Status = "uncomparable"
		default:
			check.Status = "different"
		}
	}
	row.ImageCheck = &check
}

func (h *dockerHelper) observeImage(ctx context.Context, row *client.DockerContainer, options dockerSnapshotOptions, seen map[dockerObservedRef]bool) {
	image, err := h.inspectImage(ctx, row.SourceID)
	if err != nil || image.ID != row.SourceID || image.OS != "linux" || image.Architecture != runtime.GOARCH {
		row.ImageCheck = &client.DockerImageCheck{Status: "uncomparable"}
		return
	}
	ref := observedDockerRef(row.Image)
	if ref == "" {
		if installed := installedDockerDigest(image, imageRepository(row.Image), ""); installed != "" {
			row.InstalledDigest = &installed
		}
		row.ImageCheck = &client.DockerImageCheck{Status: "untracked"}
		return
	}
	key := dockerObservedRef{ref, image.Architecture}
	seen[key] = true
	candidate, checkedAt := h.inspectObservedRegistry(key)
	applyDockerImageCheck(row, image, ref, candidate, checkedAt, options)
}

func (h *dockerHelper) serviceIDs(ctx context.Context, target dockerTargetConfig) ([]string, error) {
	data, err := h.runner.run(ctx, "", "", "container", "ls", "--all", "--no-trunc", "--format", "{{.ID}}", "--last", "2",
		"--filter", "label=com.docker.compose.project="+target.Project, "--filter", "label=com.docker.compose.service="+target.Service)
	return strings.Fields(string(data)), err
}

func (h *dockerHelper) snapshot(ctx context.Context, options dockerSnapshotOptions) client.DockerSnapshot {
	result := client.DockerSnapshot{Availability: "unavailable", Containers: make([]client.DockerContainer, 0, dockerMaxRows)}
	if _, err := h.runner.run(ctx, "", "", "version", "--format", "{{.Server.Version}}"); err != nil {
		return result
	}
	if h.allowsUpdates() && !h.matchesEngine(ctx) {
		return result
	}
	raw, err := h.runner.run(ctx, "", "", "container", "ls", "--all", "--no-trunc", "--format", "{{.ID}}", "--last", "17")
	if err != nil {
		return result
	}
	result.Availability = "available"
	ids := strings.Fields(string(raw))
	configured := make(map[string]int, len(h.cfg.Targets))
	ordered := make([]string, 0, dockerMaxRows)
	for i, target := range h.cfg.Targets {
		matches, err := h.serviceIDs(ctx, target)
		if err == nil && len(matches) == 1 && dockerHex.MatchString(matches[0]) {
			ordered = append(ordered, matches[0])
			configured[matches[0]] = i
		}
	}
	for _, id := range ids {
		if len(ordered) >= dockerMaxRows {
			break
		}
		if _, known := configured[id]; !known {
			ordered = append(ordered, id)
		}
	}
	result.Truncated = len(ids) > len(ordered)
	var states [dockerMaxRows]dockerContainerState
	for _, id := range ordered {
		state, err := h.inspectContainer(ctx, id)
		name := strings.TrimPrefix(state.Name, "/")
		if err != nil || !dockerName.MatchString(name) || !dockerImage.MatchString(state.Image) {
			result.Truncated = true
			continue
		}
		row := client.DockerContainer{Target: id, ContainerID: id, Name: name, Status: "unknown", Health: "unknown", Image: state.Image,
			SourceID: state.ImageID, Eligibility: "unmanaged"}
		switch state.State {
		case "created", "running", "paused", "restarting", "removing", "exited", "dead":
			row.Status = state.State
		}
		switch state.Health {
		case "none", "starting", "healthy", "unhealthy":
			row.Health = state.Health
		}
		if dockerProject.MatchString(state.Project) && dockerName.MatchString(state.Service) {
			row.Project, row.Service = &state.Project, &state.Service
			for _, target := range h.cfg.Targets {
				if target.Project == state.Project && target.Service == state.Service {
					row.Eligibility = "unsupportedService"
					break
				}
			}
		}
		if index, ok := configured[id]; ok {
			target := h.cfg.Targets[index]
			row.Target = dockerTargetKey(target)
			states[len(result.Containers)] = state
		}
		result.Containers = append(result.Containers, row)
	}
	// 先完成状态盘点；慢速 Compose 校验不得挤掉后续容器的监控数据。
	var seen map[dockerObservedRef]bool
	if options.imageCheck {
		seen = make(map[dockerObservedRef]bool, len(result.Containers))
	}
	// 普通观察先于可能较慢的 Compose 校验，避免后者挤掉镜像检查。
	if options.imageCheck {
		for i := range result.Containers {
			row := &result.Containers[i]
			if _, managed := configured[row.ContainerID]; !managed {
				h.observeImage(ctx, row, options, seen)
			}
		}
	}
	for i := range result.Containers {
		row := &result.Containers[i]
		if index, ok := configured[row.ContainerID]; ok {
			target := h.cfg.Targets[index]
			state := states[i]
			if ctx.Err() == nil && state.Project == target.Project && state.Service == target.Service {
				probe, stop := context.WithTimeout(ctx, 5*time.Second)
				h.enrich(probe, row, state, index, options)
				stop()
			}
			if options.imageCheck && row.ImageCheck == nil {
				h.observeImage(ctx, row, options, seen)
			}
		}
	}
	if options.imageCheck {
		h.pruneObservedRegistry(seen)
	}
	return result
}

func (h *dockerHelper) enrich(ctx context.Context, row *client.DockerContainer, state dockerContainerState, index int, options dockerSnapshotOptions) {
	target := h.cfg.Targets[index]
	image, err := h.inspectImage(ctx, row.SourceID)
	if ctx.Err() != nil && target.AllowUpdate && h.allowsUpdates() {
		row.Eligibility = "digestUnavailable"
		return
	}
	if err != nil || image.ID != row.SourceID || image.OS != "linux" || image.Architecture != runtime.GOARCH {
		row.Eligibility = "unsupportedService"
		return
	}
	repository := imageRepository(target.Image)
	if imageRepository(row.Image) != repository {
		row.Eligibility = "unsupportedService"
		return
	}
	candidate, checkedAt := h.scheduledCandidate(index, image, target.Image)
	applyDockerImageCheck(row, image, target.Image, candidate, checkedAt, options)
	switch {
	case !target.AllowUpdate || !h.allowsUpdates():
		row.Eligibility = "unmanaged"
	case row.Status != "running":
		row.Eligibility = "notRunning"
	case row.Health == "none":
		row.Eligibility = "noHealthcheck"
	case row.Health != "healthy":
		row.Eligibility = "unhealthy"
	case candidate.Digest == "":
		row.Eligibility = "digestUnavailable"
	case !h.validCompose(ctx, target, state):
		if ctx.Err() != nil {
			// 超时不是资格已改变。保留队列，下一次快照重新检查。
			row.Eligibility = "digestUnavailable"
		} else {
			row.Eligibility = "unsupportedService"
		}
	case row.InstalledDigest == nil && !dockerCandidateInstalled(candidate, image, repository):
		row.Eligibility = "unsupportedService"
	case dockerCandidateInstalled(candidate, image, repository):
		row.Eligibility = "upToDate"
	default:
		row.Eligibility = "eligible"
	}
}

func (h *dockerHelper) matchesEngine(ctx context.Context) bool {
	data, err := h.runner.run(ctx, "", "", "info", "--format", "{{json .SecurityOptions}}")
	var opts []string
	if err != nil || json.Unmarshal(data, &opts) != nil || opts == nil {
		return false
	}
	for _, option := range opts {
		if option == "name=rootless" {
			return h.cfg.Mode == "rootless"
		}
	}
	return h.cfg.Mode == dockerSystemMode
}
