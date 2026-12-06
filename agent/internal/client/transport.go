package client

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const maxResponse = 64 << 10

// Update identifies the signed version assigned to the device by the control plane.
type Update struct {
	ID      string `json:"id"`
	Version string `json:"version"`
}

type Policy struct {
	Revision        int     `json:"revision"`
	IntervalSeconds *int    `json:"intervalSeconds"`
	Update          *Update `json:"update"`

	// 旧服务端不声明此能力，客户端继续发送原有心跳。
	AcceptsResourceSnapshot   bool              `json:"acceptsResourceSnapshot"`
	AcceptsInventoryProfile   bool              `json:"acceptsInventoryProfile"`
	AcceptsPreviewUpdates     bool              `json:"acceptsPreviewUpdates,omitempty"`
	AcceptsMonitoringSeconds bool              `json:"acceptsMonitoringSeconds,omitempty"`
	Monitoring               *MonitoringPolicy `json:"-"`
}

type Heartbeat struct {
	Version           string            `json:"version"`
	OS                string            `json:"os"`
	Arch              string            `json:"arch"`
	Build             string            `json:"build"`
	AppliedRevision   int               `json:"appliedRevision"`
	IntervalSeconds   int               `json:"intervalSeconds"`
	ResourceSnapshot  *ResourceSnapshot `json:"resourceSnapshot,omitempty"`
	InventoryProfile  *InventoryProfile `json:"inventoryProfile,omitempty"`
	PreviewUpdates    bool              `json:"previewUpdates,omitempty"`
	MonitoringSeconds bool              `json:"monitoringSeconds,omitempty"`
}

// ResourceSnapshot 中的 nil 表示单项暂不可用，与真实的 0% 区分。
type ResourceSnapshot struct {
	CPUPercent      *float64 `json:"cpuPercent"`
	MemoryPercent   *float64 `json:"memoryPercent"`
	RootDiskPercent *float64 `json:"rootDiskPercent"`
}

type UpdateResult struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Status  string `json:"status"`
	Message string `json:"message,omitempty"`
}

type Transport struct {
	Client *http.Client
}

var defaultClient = &http.Client{
	Transport: &http.Transport{
		Proxy:           http.ProxyFromEnvironment,
		TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12},
	},
	CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse },
	Timeout:       10 * time.Second,
}

type HTTPError struct{ Status int }

func (e *HTTPError) Error() string {
	return fmt.Sprintf("天王看板拒绝设备请求（HTTP %d）", e.Status)
}

func ServerURL(value string) (string, error) {
	u, err := url.Parse(strings.TrimSpace(value))
	if err != nil || u.Scheme != "https" || u.Hostname() == "" || u.User != nil || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" || u.Opaque != "" {
		return "", fmt.Errorf("服务器地址必须是有效的 HTTPS 应用根地址，不含身份信息、查询或锚点")
	}
	return strings.TrimRight(u.String(), "/"), nil
}

func post[T any](ctx context.Context, t *Transport, server, path, credential string, payload any) (T, error) {
	return postWithStatus[T](ctx, t, server, path, credential, payload, true)
}

func postWithStatus[T any](ctx context.Context, t *Transport, server, path, credential string, payload any, allowCreated bool) (T, error) {
	var result struct {
		Data *T `json:"data"`
	}
	var zero T
	if _, err := ServerURL(server); err != nil {
		return zero, err
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return zero, fmt.Errorf("无法编码请求")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, server+"/api/hostAgents/v1/"+path, bytes.NewReader(data))
	if err != nil {
		return zero, fmt.Errorf("无法构造设备请求")
	}
	req.Header.Set("Content-Type", "application/json")
	if credential != "" {
		req.Header.Set("Authorization", "Bearer "+credential)
	}
	c := t.Client
	if c == nil {
		c = defaultClient
	}
	resp, err := c.Do(req)
	if err != nil {
		return zero, fmt.Errorf("无法与天王看板建立安全连接")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK && !(allowCreated && resp.StatusCode == http.StatusCreated) {
		return zero, &HTTPError{Status: resp.StatusCode}
	}
	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponse+1))
	if err != nil || len(body) > maxResponse || json.Unmarshal(body, &result) != nil || result.Data == nil {
		return zero, fmt.Errorf("天王看板返回了无效或过大的设备响应")
	}
	return *result.Data, nil
}

func (t *Transport) Enroll(ctx context.Context, server, token string) (string, error) {
	data, err := post[struct {
		Credential string `json:"credential"`
	}](ctx, t, server, "enroll", "", struct {
		Token string `json:"token"`
	}{token})
	if err == nil && (len(data.Credential) < 32 || len(data.Credential) > 256 || strings.ContainsAny(data.Credential, "\r\n\t ")) {
		err = fmt.Errorf("天王看板未返回有效的设备凭据")
	}
	return data.Credential, err
}

func (t *Transport) Heartbeat(ctx context.Context, server, credential string, payload Heartbeat) (Policy, error) {
	data, err := post[struct {
		Policy
		Monitoring json.RawMessage `json:"monitoring"`
	}](ctx, t, server, "heartbeat", credential, payload)
	// An absent (old server) or malformed extension must not change heartbeat behavior.
	if err == nil && len(data.Monitoring) != 0 {
		var policy *MonitoringPolicy
		if json.Unmarshal(data.Monitoring, &policy) == nil && policy != nil && policy.valid() {
			if !payload.MonitoringSeconds || !data.AcceptsMonitoringSeconds {
				policy.SampleIntervalSeconds = 0
				policy.TrackedResources = nil
			}
			data.Policy.Monitoring = policy
		}
	}
	return data.Policy, err
}

func (t *Transport) UpdatePolicy(ctx context.Context, server, credential string) (*Update, error) {
	data, err := post[struct {
		Update *Update `json:"update"`
	}](ctx, t, server, "policy", credential, struct{}{})
	return data.Update, err
}

func (t *Transport) Report(ctx context.Context, server, credential string, result UpdateResult) error {
	data, err := post[struct {
		OK bool `json:"ok"`
	}](ctx, t, server, "updateResult", credential, result)
	if err == nil && !data.OK {
		return fmt.Errorf("天王看板未确认更新回执")
	}
	return err
}
