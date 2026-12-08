package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"net/url"
	"time"
)

func dockerEngineCandidate(ctx context.Context, socket, ref, arch string) (dockerCandidate, error) {
	ctx, cancel := context.WithTimeout(ctx, 25*time.Second)
	defer cancel()
	dialer := net.Dialer{Timeout: 3 * time.Second}
	transport := &http.Transport{DisableKeepAlives: true, DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
		return dialer.DialContext(ctx, "unix", socket)
	}}
	httpClient := http.Client{Transport: transport, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://localhost/distribution/"+url.PathEscape(ref)+"/json", nil)
	if err != nil {
		return dockerCandidate{}, err
	}
	res, err := httpClient.Do(req)
	if err != nil {
		return dockerCandidate{}, err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK {
		return dockerCandidate{}, errors.New("Docker Engine 未能查询镜像清单")
	}
	digest, err := readDockerDistribution(res.Body, arch)
	if err != nil {
		return dockerCandidate{}, err
	}
	return dockerCandidate{Digest: digest, Reference: ref}, nil
}

func readDockerDistribution(body io.Reader, arch string) (string, error) {
	const maxSize = 64 << 10
	raw, err := io.ReadAll(io.LimitReader(body, maxSize+1))
	var info struct {
		Descriptor struct{ MediaType, Digest string }
		Platforms  []struct{ OS, Architecture, Variant string }
	}
	if err != nil || len(raw) > maxSize || json.Unmarshal(raw, &info) != nil || !dockerDigest.MatchString(info.Descriptor.Digest) {
		return "", errors.New("Docker Engine 未返回有效的清单摘要")
	}
	switch info.Descriptor.MediaType {
	case "application/vnd.docker.distribution.manifest.v2+json", "application/vnd.oci.image.manifest.v1+json":
		if len(info.Platforms) != 1 {
			return "", errors.New("单平台清单未返回唯一平台")
		}
	case "application/vnd.docker.distribution.manifest.list.v2+json", "application/vnd.oci.image.index.v1+json":
	default:
		return "", errors.New("Docker Engine 返回了不支持的清单类型")
	}
	matches := 0
	for _, platform := range info.Platforms {
		if platform.OS == "linux" && platform.Architecture == arch && (platform.Variant == "" || arch == "arm64" && platform.Variant == "v8") {
			matches++
		}
	}
	if matches != 1 {
		return "", errors.New("Docker Engine 未返回唯一匹配的 Linux 平台")
	}
	return info.Descriptor.Digest, nil
}
