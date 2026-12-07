package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sync"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

type acceptedPolicy struct {
	Revision        int  `json:"revision"`
	IntervalSeconds *int `json:"intervalSeconds"`
}

func (app application) serve(ctx context.Context, ready func() error) error {
	id, err := app.paths.loadIdentity()
	if err != nil {
		return err
	}
	local, err := app.paths.loadLocal()
	if err != nil {
		return err
	}
	managed := ready != nil
	// 重绑定时新设备的配置版本从零开始，不沿用前一个身份的覆盖值。
	identityKey := sha256.Sum256([]byte(id.Server + "\x00" + id.Credential))
	cache := filepath.Join(app.paths.state, fmt.Sprintf("policy-%x.json", identityKey))
	policy := acceptedPolicy{}
	if managed {
		saved, err := readJSON[acceptedPolicy](cache)
		if err == nil && saved.Revision >= 0 && (saved.IntervalSeconds == nil || validInterval(*saved.IntervalSeconds)) {
			policy = saved
		}
	}
	state := runningState{Version: app.version, PID: os.Getpid(), PreviewUpdates: app.previewReleaseURL != ""}
	refreshState := func() error {
		previous := state
		state.Revision = policy.Revision
		state.Source = "local"
		state.IntervalSeconds = local.IntervalSeconds
		if policy.IntervalSeconds != nil {
			state.Source = "server"
			state.IntervalSeconds = *policy.IntervalSeconds
		}
		if managed && state != previous {
			return writeJSON(app.paths.runtimeState(), state, -1, 0640)
		}
		return nil
	}
	if err := refreshState(); err != nil {
		return fmt.Errorf("无法写入本地就绪状态：%w", err)
	}
	if managed {
		defer os.Remove(app.paths.runtimeState())
		if err := ready(); err != nil {
			return err
		}
	}
	var setMonitoring func(*client.MonitoringPolicy)
	if managed {
		var stopMonitoring func()
		setMonitoring, stopMonitoring = app.startMonitoring(ctx, id, identityKey)
		defer stopMonitoring()
	}
	if managed {
		workers, stopWorkers := context.WithCancel(ctx)
		var group sync.WaitGroup
		group.Go(func() { app.runAgentChecks(workers, id) })
		group.Go(func() { app.runAgentDocker(workers, id) })
		defer func() { stopWorkers(); group.Wait() }()
	}
	backoff := time.Duration(0)
	var sampler resourceSampler
	acceptsSnapshot := false
	acceptsInventoryProfile := false
	acceptsPreviewUpdates := false
	acceptsMonitoringSeconds := false
	var nextInventoryProfile time.Time
	for ctx.Err() == nil {
		value, err := app.paths.loadLocal()
		if err == nil {
			local = value
		}
		if err := refreshState(); err != nil {
			return err
		}
		beat := client.Heartbeat{
			Version: app.version, OS: runtime.GOOS, Arch: runtime.GOARCH, Build: app.build,
			AppliedRevision: state.Revision, IntervalSeconds: state.IntervalSeconds,
			PreviewUpdates:    managed && state.PreviewUpdates && acceptsPreviewUpdates,
			MonitoringSeconds: managed && acceptsMonitoringSeconds,
		}
		beat.ResourceSnapshot = sampler.sample(acceptsSnapshot)
		if acceptsInventoryProfile && !time.Now().Before(nextInventoryProfile) {
			beat.InventoryProfile = collectInventoryProfile()
		}
		response, err := app.transport.Heartbeat(ctx, id.Server, id.Credential, beat)
		if setMonitoring != nil {
			var rejected *client.HTTPError
			if err == nil {
				setMonitoring(response.Monitoring)
			} else if errors.As(err, &rejected) && (rejected.Status == 401 || rejected.Status == 403) {
				setMonitoring(nil)
			} else if beat.MonitoringSeconds && errors.As(err, &rejected) && rejected.Status == 400 {
				// A rolled-back server can reject the negotiated field; stop v2 uploads before retrying an old heartbeat.
				setMonitoring(nil)
			}
		}
		if err == nil {
			if response.Revision < 0 || (response.IntervalSeconds != nil && !validInterval(*response.IntervalSeconds)) {
				err = errors.New("后台配置无效，保留最后有效值")
			} else if response.Revision > policy.Revision {
				next := acceptedPolicy{response.Revision, response.IntervalSeconds}
				if !managed || writeJSON(cache, next, -1, 0640) == nil {
					policy = next
				} else {
					err = errors.New("无法保存后台配置，保留最后有效值")
				}
			}
		}
		// 连接故障或服务端回滚后，先恢复兼容心跳，再重新确认采集能力。
		acceptsSnapshot = err == nil && response.AcceptsResourceSnapshot
		acceptsInventoryProfile = err == nil && response.AcceptsInventoryProfile
		acceptsPreviewUpdates = err == nil && response.AcceptsPreviewUpdates
		acceptsMonitoringSeconds = err == nil && response.AcceptsMonitoringSeconds
		if !acceptsInventoryProfile {
			nextInventoryProfile = time.Time{}
		} else if beat.InventoryProfile != nil {
			nextInventoryProfile = time.Now().Add(5 * time.Minute)
		}
		if err != nil && ctx.Err() == nil {
			if backoff == 0 {
				backoff = 5 * time.Second
				fmt.Fprintln(app.diagnostics, err)
			} else {
				backoff = min(2*backoff, 60*time.Second)
			}
		} else {
			backoff = 0
		}
		if err := refreshState(); err != nil {
			return err
		}
		delay := time.Duration(state.IntervalSeconds) * time.Second
		if backoff > 0 {
			delay = backoff
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
		case <-timer.C:
		}
	}
	return nil
}
