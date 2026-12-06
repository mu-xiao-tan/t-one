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

type dockerCandidate struct{ Digest, ImageID string }

func dockerTargetKey(target dockerTargetConfig) string {
	// 更换本机部署路径或镜像授权后，旧看板策略和任务不适用。
	digest := sha256.Sum256([]byte(target.Project + "\x00" + target.Service + "\x00" + target.ComposeFile + "\x00" + taggedImage(target.Image)))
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

func (h *dockerHelper) remoteCandidate(ctx context.Context, image, arch string) (dockerCandidate, error) {
	ctx, cancel := context.WithTimeout(ctx, 7*time.Second)
	defer cancel()
	raw, err := h.runner.run(ctx, "", "", "buildx", "imagetools", "inspect", "--raw", taggedImage(image))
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
	return dockerCandidate{digest, descriptor.Config.Digest}, nil
}

func (h *dockerHelper) serviceIDs(ctx context.Context, target dockerTargetConfig) ([]string, error) {
	data, err := h.runner.run(ctx, "", "", "container", "ls", "--all", "--no-trunc", "--format", "{{.ID}}", "--last", "2",
		"--filter", "label=com.docker.compose.project="+target.Project, "--filter", "label=com.docker.compose.service="+target.Service)
	return strings.Fields(string(data)), err
}

func (h *dockerHelper) snapshot(ctx context.Context) client.DockerSnapshot {
	result := client.DockerSnapshot{Availability: "unavailable", Containers: make([]client.DockerContainer, 0, dockerMaxRows)}
	if _, err := h.runner.run(ctx, "", "", "version", "--format", "{{.Server.Version}}"); err != nil {
		return result
	}
	if h.cfg.Mode == "rootless" && !h.rootless(ctx) {
		return result
	}
	raw, err := h.runner.run(ctx, "", "", "container", "ls", "--all", "--no-trunc", "--format", "{{.ID}}", "--last", "17")
	if err != nil {
		return result
	}
	result.Availability = "available"
	ids := strings.Fields(string(raw))
	configured := make(map[string]dockerTargetConfig, len(h.cfg.Targets))
	ordered := make([]string, 0, dockerMaxRows)
	for _, target := range h.cfg.Targets {
		matches, err := h.serviceIDs(ctx, target)
		if err == nil && len(matches) == 1 && dockerHex.MatchString(matches[0]) {
			ordered = append(ordered, matches[0])
			configured[matches[0]] = target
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
		if target, ok := configured[id]; ok {
			row.Target = dockerTargetKey(target)
			if state.Project == target.Project && state.Service == target.Service {
				// 为后续允许项目留出探测时间；慢仓库只使该项目摘要暂不可用。
				probe, stop := context.WithTimeout(ctx, 3*time.Second)
				h.enrich(probe, &row, state, target)
				stop()
			}
		}
		result.Containers = append(result.Containers, row)
	}
	return result
}

func (h *dockerHelper) enrich(ctx context.Context, row *client.DockerContainer, state dockerContainerState, target dockerTargetConfig) {
	image, err := h.inspectImage(ctx, state.ImageID)
	if err != nil || image.OS != "linux" || image.Architecture != runtime.GOARCH {
		row.Eligibility = "unsupportedService"
		return
	}
	repository := imageRepository(target.Image)
	if imageRepository(state.Image) != repository {
		row.Eligibility = "unsupportedService"
		return
	}
	installed := installedDockerDigest(image, repository, "")
	if installed != "" {
		row.InstalledDigest = &installed
	}
	candidate, err := h.remoteCandidate(ctx, target.Image, image.Architecture)
	if err != nil {
		row.Eligibility = "digestUnavailable"
		return
	}
	row.RemoteDigest = &candidate.Digest
	if installed := installedDockerDigest(image, repository, candidate.Digest); installed != "" {
		row.InstalledDigest = &installed
	}
	switch {
	case !target.AllowUpdate:
		row.Eligibility = "unmanaged"
	case state.State != "running":
		row.Eligibility = "notRunning"
	case state.Health == "none":
		row.Eligibility = "noHealthcheck"
	case state.Health != "healthy":
		row.Eligibility = "unhealthy"
	case !h.validCompose(ctx, target, state):
		row.Eligibility = "unsupportedService"
	case installed == "" && candidate.ImageID != state.ImageID:
		row.Eligibility = "unsupportedService"
	case candidate.ImageID == state.ImageID:
		row.Eligibility = "upToDate"
	default:
		row.Eligibility = "eligible"
	}
}

func (h *dockerHelper) rootless(ctx context.Context) bool {
	data, err := h.runner.run(ctx, "", "", "info", "--format", "{{json .SecurityOptions}}")
	var opts []string
	if err != nil || json.Unmarshal(data, &opts) != nil {
		return false
	}
	for _, option := range opts {
		if option == "name=rootless" {
			return true
		}
	}
	return false
}
