package main

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"net"
	"net/http"
	"path/filepath"
	"strings"
	"testing"
)

func TestDockerSystemCandidateUsesEngineWithoutPulling(t *testing.T) {
	const digest = "sha256:257b5e59d1dfe78b5108da03c55c190c9383c9141fdd86aedbba7cfd6e55db22"
	const requestPath = "/distribution/docker.io/helloworldz1024/proxynodehub:latest/json"
	socket := filepath.Join(t.TempDir(), "engine.sock")
	list, err := net.Listen("unix", socket)
	if err != nil {
		t.Fatal(err)
	}
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != requestPath || r.URL.RawQuery != "" {
			t.Errorf("候选检测不能拉取镜像或调用其他端点：%s %s", r.Method, r.URL.RequestURI())
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		fmt.Fprintf(w, `{"Descriptor":{"mediaType":"application/vnd.docker.distribution.manifest.v2+json","digest":%q},"Platforms":[{"architecture":"amd64","os":"linux"}]}`, digest)
	})}
	defer server.Close()
	go server.Serve(list)
	h := dockerHelper{cfg: dockerHelperConfigFile{Mode: dockerSystemMode, Socket: socket}, runner: dockerFake(func(context.Context, string, string, ...string) ([]byte, error) {
		return nil, errors.New("Buildx 直连不可用")
	})}
	got, err := h.remoteCandidate(t.Context(), "helloworldz1024/proxynodehub:latest", "amd64")
	if err != nil || got.Digest != digest || got.Reference != "docker.io/helloworldz1024/proxynodehub:latest" {
		t.Fatalf("应从 Docker Engine 取得原摘要：候选=%+v，错误=%v", got, err)
	}
}

func TestDockerEngineCandidateRequiresUniqueMatchingPlatform(t *testing.T) {
	for _, tc := range []struct {
		name, media, platforms string
		ok                     bool
	}{
		{"单平台", "manifest.v2", `[{"os":"linux","architecture":"amd64"}]`, true},
		{"镜像索引", "manifest.list.v2", `[{"os":"linux","architecture":"arm64"},{"os":"linux","architecture":"amd64"}]`, true},
		{"不同平台", "manifest.v2", `[{"os":"windows","architecture":"amd64"}]`, false},
		{"缺失平台", "manifest.v2", `[]`, false},
		{"重复平台", "manifest.list.v2", `[{"os":"linux","architecture":"amd64"},{"os":"linux","architecture":"amd64"}]`, false},
		{"不支持的清单", "manifest.v1", `[{"os":"linux","architecture":"amd64"}]`, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			digest := "sha256:" + strings.Repeat("a", 64)
			payload := fmt.Appendf(nil, `{"Descriptor":{"mediaType":"application/vnd.docker.distribution.%s+json","digest":%q},"Platforms":%s}`, tc.media, digest, tc.platforms)
			got, err := readDockerDistribution(bytes.NewReader(payload), "amd64")
			if (err == nil) != tc.ok || tc.ok && got != digest {
				t.Fatalf("可用=%v，摘要=%s，错误=%v", tc.ok, got, err)
			}
		})
	}
}
