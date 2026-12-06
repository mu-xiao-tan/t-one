package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/update"
)

func (app application) controller(ctx context.Context) (update.Controller, error) {
	if err := app.checkUpdateChannel(updaterName, nil); err != nil {
		return update.Controller{}, err
	}
	kernel, err := command(ctx, "uname", "-r")
	if err != nil {
		return update.Controller{}, err
	}
	return app.updateController(kernel, update.Service{
		Running: activeService,
		Restart: func(ctx context.Context) error {
			_, err := command(ctx, "systemctl", "restart", daemonUnit)
			return err
		},
		Stop:   func(ctx context.Context) error { _, err := command(ctx, "systemctl", "stop", daemonUnit); return err },
		Health: app.checkHealth,
	})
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
				if err == nil && linkErr == nil && state.PID == pid && state.Version == expected && exe == wanted && state.PreviewUpdates == (app.previewReleaseURL != "") {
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

func (app application) installedForUpdate() error {
	if _, err := os.Readlink(filepath.Join(app.paths.root, "current")); err != nil {
		return errors.New("请先安装 Agent 系统服务")
	}
	return nil
}
