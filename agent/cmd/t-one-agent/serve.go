package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"syscall"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func notifyReady() error {
	socket := os.Getenv("NOTIFY_SOCKET")
	if socket == "" {
		return errors.New("systemd 未提供就绪通知地址")
	}
	if socket[0] == '@' {
		socket = "\x00" + socket[1:]
	}
	conn, err := net.DialUnix("unixgram", nil, &net.UnixAddr{Name: socket, Net: "unixgram"})
	if err != nil {
		return err
	}
	defer conn.Close()
	_, err = conn.Write([]byte("READY=1"))
	return err
}

type acceptedPolicy struct {
	Revision        int  `json:"revision"`
	IntervalSeconds *int `json:"intervalSeconds"`
}

func isProcessRunning(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

func (app application) serve(ctx context.Context) error {
	id, err := app.paths.loadIdentity()
	if err != nil {
		return err
	}
	local, err := app.paths.loadLocal()
	if err != nil {
		return err
	}
	// systemd associates RuntimeDirectory with the service account; foreground mode need not write it.
	managed := os.Getenv("INVOCATION_ID") != "" && os.Getenv("RUNTIME_DIRECTORY") == app.paths.runtime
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
	state := runningState{Version: app.version, PID: os.Getpid()}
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
		if err := notifyReady(); err != nil {
			return fmt.Errorf("无法通知 systemd 服务已就绪：%w", err)
		}
	}
	backoff := time.Duration(0)
	var sampler resourceSampler
	acceptsSnapshot := false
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
		}
		if acceptsSnapshot {
			beat.ResourceSnapshot = sampler.sample()
		}
		response, err := app.transport.Heartbeat(ctx, id.Server, id.Credential, beat)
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
		if !acceptsSnapshot {
			sampler.previous = cpuTimes{}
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
