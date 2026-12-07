package main

import (
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestDockerSystemComposeRejectsExternalInputs(t *testing.T) {
	for _, tc := range []struct {
		name, model string
		allowed     bool
	}{
		{"单一文件和命名卷", "services: {web: {image: 'nginx:stable', volumes: ['data:/data']}}\nvolumes: {data: {}}", true},
		{"环境变量名称和标签不当作 Compose 字段", "services: {web: {environment: {include: hello, file: world}, labels: {env_file: test}}}", true},
		{"include", "include: [other.yml]\nservices: {}", false},
		{"extends", "services: {web: {extends: {file: external.yml, service: backend}}}", false},
		{"env_file", "services: {web: {env_file: '../config.env'}}", false},
		{"label_file", "services: {web: {label_file: 'labels.txt'}}", false},
		{"文件型密钥", "secrets: {cert: {file: '/etc/secret'}}", false},
		{"文件型配置", "configs: {web: {file: '/etc/service.cfg'}}", false},
		{"环境密钥", "secrets: {app_key: {environment: APP_KEY}}", false},
		{"合并键", "x-default: &defaults {env_file: outside}\nservices: {web: {<<: *defaults}}", false},
		{"多个文档", "services: {}\n---\ninclude: [other.yml]", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := validateSystemDockerCompose([]byte(tc.model)); (err == nil) != tc.allowed {
				t.Fatalf("允许=%v，校验结果=%v", tc.allowed, err)
			}
		})
	}
}

func TestDockerObservationDoesNotExposeUpdateEndpoint(t *testing.T) {
	for _, mode := range []string{"rootfulObserve", dockerSystemMode} {
		helper := dockerHelper{cfg: dockerHelperConfigFile{Mode: mode}, observeOnly: mode == dockerSystemMode,
			runner: dockerFake(func(_ context.Context, _, _ string, args ...string) ([]byte, error) {
				t.Fatalf("只读助手不应执行 Docker 指令：%v", args)
				return nil, nil
			})}
		res := httptest.NewRecorder()
		helper.ServeHTTP(res, httptest.NewRequest(http.MethodPost, "/v1/update", strings.NewReader(`{}`)))
		if res.Code != http.StatusNotFound {
			t.Fatalf("%s 不应提供更新端点，实际返回 HTTP %d", mode, res.Code)
		}
	}
}

func TestDockerSystemComposeExecutesOnlyApprovedBytes(t *testing.T) {
	dir := t.TempDir()
	file := filepath.Join(dir, "compose.yaml")
	const original = "services:\n  web:\n    image: nginx:stable\n    volumes: ['./data:/data']\n  worker:\n    image: nginx:stable\n"
	if err := os.WriteFile(file, []byte(original), 0664); err != nil {
		t.Fatal(err)
	}
	ref := "docker.io/library/nginx@sha256:" + strings.Repeat("a", 64)
	target := dockerTargetConfig{Project: "fixture", Service: "web", ComposeFile: file, Image: "nginx:stable", ComposeSHA256: fmt.Sprintf("%x", sha256.Sum256([]byte(original)))}
	calls := 0
	helper := dockerHelper{cfg: dockerHelperConfigFile{Mode: dockerSystemMode}, runner: dockerFake(func(_ context.Context, cwd, document string, args ...string) ([]byte, error) {
		calls++
		if cwd != "" || strings.Contains(strings.Join(args, " "), file) || !strings.Contains(strings.Join(args, " "), "--project-directory "+dir+" --project-name fixture --env-file /dev/null --file -") {
			t.Fatalf("Compose must read approved stdin using the original project directory: %q %v", cwd, args)
		}
		if !strings.Contains(document, ref) || strings.Count(document, "nginx:stable") != 1 || !strings.Contains(document, "./data:/data") {
			t.Fatalf("unexpected Compose payload: %s", document)
		}
		return nil, nil
	})}
	if _, err := helper.compose(t.Context(), target, ref, "config", "--hash=web"); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(original+"# changed after authorization\n"), 0664); err != nil {
		t.Fatal(err)
	}
	if _, err := helper.compose(t.Context(), target, ref, "up", "web"); err == nil || calls != 1 {
		t.Fatalf("changed source was executed, calls=%d, err=%v", calls, err)
	}
}
