package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"syscall"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const dockerHelperSocket = "/run/t-one-agent-docker.sock"
const dockerMaxBody = 16 << 10
const dockerCandidateHeader = "X-T-One-Docker-Candidate-Image"
const dockerImageCheckHeader = "X-T-One-Docker-Image-Check"

type dockerLocalClient struct{ http *http.Client }

func newDockerLocalClient() dockerLocalClient {
	return dockerLocalClient{&http.Client{
		Transport: &http.Transport{DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			info, err := os.Lstat(dockerHelperSocket)
			if err != nil {
				return nil, err
			}
			stat, ok := info.Sys().(*syscall.Stat_t)
			if !ok || stat.Uid != 0 || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm() != 0660 {
				return nil, errors.New("Docker 助手监听地址未由管理员保护")
			}
			dialer := net.Dialer{Timeout: 3 * time.Second}
			return dialer.DialContext(ctx, "unix", dockerHelperSocket)
		}, DisableKeepAlives: true},
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	}}
}

func (c dockerLocalClient) close() { c.http.CloseIdleConnections() }

func (c dockerLocalClient) request(ctx context.Context, method, path string, input, output any, options dockerSnapshotOptions) error {
	var body io.Reader
	if input != nil {
		encoded, err := json.Marshal(input)
		if err != nil {
			return err
		}
		body = bytes.NewReader(encoded)
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://localhost"+path, body)
	if err != nil {
		return err
	}
	if options.candidateImage {
		req.Header.Set(dockerCandidateHeader, "true")
	}
	if options.imageCheck {
		req.Header.Set(dockerImageCheckHeader, "true")
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return errors.New("Docker 助手暂不可用")
	}
	limit := dockerMaxBody
	if options.candidateImage || options.imageCheck {
		// 16 条记录均附带候选标签时仍可完整读取快照。
		limit = 24 << 10
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, int64(limit)+1))
	if err != nil || len(raw) > limit {
		return errors.New("Docker 助手响应无效")
	}
	return json.Unmarshal(raw, output)
}

func (c dockerLocalClient) snapshot(ctx context.Context, options dockerSnapshotOptions) client.DockerSnapshot {
	ctx, cancel := context.WithTimeout(ctx, 55*time.Second)
	defer cancel()
	var snapshot client.DockerSnapshot
	if err := c.request(ctx, http.MethodGet, "/v1/snapshot", nil, &snapshot, options); err != nil {
		availability := "unavailable"
		if errors.Is(err, os.ErrNotExist) {
			availability = "disabled"
		}
		return client.DockerSnapshot{Availability: availability, Containers: []client.DockerContainer{}}
	}
	return snapshot
}

func (c dockerLocalClient) update(ctx context.Context, job client.DockerJob) *client.DockerResult {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Minute)
	defer cancel()
	var result client.DockerResult
	if c.request(ctx, http.MethodPost, "/v1/update", job, &result, dockerSnapshotOptions{}) != nil || result.ID != job.ID {
		return nil
	}
	return &result
}
