package main

import (
	"context"
	"net/http"
	"net/http/httptest"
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
