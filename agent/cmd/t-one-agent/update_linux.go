package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"github.com/mu-xiao-tan/t-one/agent/internal/update"
)

func (app application) controller(ctx context.Context) (update.Controller, error) {
	var key ed25519.PublicKey
	if app.trustKey != "" {
		decoded, err := base64.StdEncoding.DecodeString(app.trustKey)
		if err != nil || len(decoded) != ed25519.PublicKeySize {
			return update.Controller{}, errors.New("构建内置的更新公钥无效")
		}
		key = ed25519.PublicKey(decoded)
	}
	kernel, err := command(ctx, "uname", "-r")
	if err != nil {
		return update.Controller{}, err
	}
	return update.Controller{
		Root:     app.paths.root,
		Store:    update.Store{URL: update.OfficialStoreURL, PublicKey: key},
		Identity: update.Identity{OS: runtime.GOOS, Arch: runtime.GOARCH, Build: app.build, Protocol: 1, Kernel: kernel},
		Service: update.Service{
			Running: activeService,
			Restart: func(ctx context.Context) error {
				_, err := command(ctx, "systemctl", "restart", daemonUnit)
				return err
			},
			Stop:   func(ctx context.Context) error { _, err := command(ctx, "systemctl", "stop", daemonUnit); return err },
			Health: app.checkHealth,
		},
		Report: func(ctx context.Context, result update.Result) error {
			id, err := app.paths.loadIdentity()
			if err != nil {
				return err
			}
			err = app.transport.Report(ctx, id.Server, id.Credential, client.UpdateResult{ID: result.ID, Version: result.Version, Status: result.Status, Message: result.Message})
			var response *client.HTTPError
			if result.Status != update.Updating && errors.As(err, &response) && response.Status == 404 {
				// 设备解绑并重新接入后，旧绑定的记录不属于新身份；保留本地结果，但不锁死后续更新。
				return nil
			}
			return err
		},
	}, nil
}

func (app application) checkHealth(ctx context.Context, expected string) error {
	ctx, cancel := timeout(ctx)
	defer cancel()
	for {
		if active, err := activeService(ctx); err == nil && active {
			value, err := serviceValue(ctx, "MainPID")
			pid, numErr := strconv.Atoi(value)
			if err == nil && numErr == nil && pid > 0 {
				state, err := readJSON[runningState](app.paths.runtimeState())
				exe, linkErr := os.Readlink(fmt.Sprintf("/proc/%d/exe", pid))
				wanted := filepath.Join(app.paths.root, "versions", expected, "t-one-agent")
				if err == nil && linkErr == nil && state.PID == pid && state.Version == expected && exe == wanted {
					return nil
				}
			}
		}
		timer := time.NewTimer(200 * time.Millisecond)
		select {
		case <-ctx.Done():
			timer.Stop()
			return errors.New("未确认目标版本的服务进程已就绪")
		case <-timer.C:
		}
	}
}

func (app application) startInstalled(ctx context.Context, operation string) error {
	load, err := serviceValue(ctx, "LoadState")
	if err != nil {
		return err
	}
	if load != "loaded" {
		return errors.New("请先安装 Agent 系统服务")
	}
	if operation == "start" {
		if active, err := activeService(ctx); err == nil && active {
			fmt.Fprintln(app.out, "服务已运行")
			return nil
		}
	}
	ctl, err := app.controller(ctx)
	if err != nil {
		return err
	}
	result, err := ctl.Start(ctx)
	if err != nil {
		return err
	}
	if result.Status != "" {
		fmt.Fprintf(app.out, "更新验证：%s %s\n", result.Version, result.Status)
	}
	if active, err := activeService(ctx); err != nil {
		return err
	} else if !active {
		return errors.New("服务未运行")
	}
	fmt.Fprintln(app.out, "服务已运行")
	return nil
}

func (app application) update(ctx context.Context, commandName string, args []string) error {
	check := len(args) == 1 && args[0] == "--check" && commandName == "update"
	if len(args) != 0 && !check {
		return errors.New("用法：t-one-agent update [--check]")
	}
	if err := adminRequired(); err != nil {
		return err
	}
	if _, err := os.Readlink(filepath.Join(app.paths.root, "current")); err != nil {
		return errors.New("请先安装 Agent 系统服务")
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	ctl, err := app.controller(ctx)
	if err != nil {
		return err
	}
	if !check {
		if _, err := ctl.Recover(ctx); err != nil {
			return err
		}
	}
	id, err := app.paths.loadIdentity()
	if err != nil {
		return err
	}
	assigned, err := app.transport.UpdatePolicy(ctx, id.Server, id.Credential)
	if err != nil {
		return err
	}
	if assigned == nil {
		if commandName == "update" {
			fmt.Fprintln(app.out, "当前设备没有待安装的版本。")
		}
		return nil
	}
	if assigned.ID == "" || strings.TrimSpace(assigned.Version) == "" {
		return errors.New("后台更新策略无效")
	}
	if check {
		resolved, err := ctl.Check(ctx, assigned.Version)
		if err != nil {
			return err
		}
		if resolved == "" {
			fmt.Fprintln(app.out, "目标版本已安装，无需更新。")
			return nil
		}
		fmt.Fprintf(app.out, "已验证目标版本：%s\n", resolved)
		return nil
	}
	result, err := ctl.Apply(ctx, update.Request{ID: assigned.ID, Version: assigned.Version})
	if result.Status != "" {
		fmt.Fprintf(app.out, "%s %s\n", result.Version, result.Status)
	}
	return err
}
