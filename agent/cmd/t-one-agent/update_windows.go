package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/update"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
)

const updaterName = "t-one-agent-updater.exe"

func windowsKernel(build string) (string, error) {
	v := windows.RtlGetVersion()
	legacy := v.MajorVersion == 6 && (v.MinorVersion == 1 && v.BuildNumber >= 7601 && v.ServicePackMajor >= 1 || v.MinorVersion == 2 && v.BuildNumber >= 9200 || v.MinorVersion == 3 && v.BuildNumber >= 9600)
	modern := v.MajorVersion > 10 || v.MajorVersion == 10 && v.BuildNumber >= 14393
	if !(build == "standard" && modern || build == "compat" && legacy) {
		return "", errors.New("当前 Windows 与 Agent 构建类型不匹配：兼容包需要 Server 2008 R2 SP1、2012 或 2012 R2，标准包需要 Server 2016 或更新版本")
	}
	return fmt.Sprintf("%d.%d.%d", v.MajorVersion, v.MinorVersion, v.BuildNumber), nil
}

func (app application) managedWindowsImage() error {
	if err := app.matchWindowsBuild(); err != nil {
		return err
	}
	version, err := update.CurrentWindows(app.paths.root)
	if err != nil {
		return err
	}
	path := filepath.Join(app.paths.root, "versions", version, "t-one-agent.exe")
	if version != app.version || !sameProcessImage(uint32(os.Getpid()), path) {
		return errors.New("Agent 服务进程不是当前选定的安装版本")
	}
	return nil
}

func (app application) matchWindowsBuild() error {
	build, err := update.WindowsBuild(app.paths.root)
	if err != nil {
		return err
	}
	if build != app.build {
		return errors.New("更新器与 Windows 安装的构建类型不匹配")
	}
	return nil
}

func (app application) installedForUpdate() error {
	if err := app.matchWindowsBuild(); err != nil {
		return err
	}
	_, err := update.CurrentWindows(app.paths.root)
	return err
}

func (app application) controller(context.Context) (update.Controller, error) {
	if err := app.installedForUpdate(); err != nil {
		return update.Controller{}, err
	}
	if err := app.checkUpdateChannel(updaterName, nil); err != nil {
		return update.Controller{}, err
	}
	kernel, err := windowsKernel(app.build)
	if err != nil {
		return update.Controller{}, err
	}
	return app.updateController(kernel, update.Service{
		Running:          app.windowsRunning,
		Restart:          app.windowsRestart,
		Stop:             app.windowsStop,
		Health:           app.windowsHealth,
		StopBeforeSwitch: true,
		Select:           app.windowsSelect,
	})
}

func (app application) windowsRunning(ctx context.Context) (bool, error) {
	s, _, err := app.ownedService(windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return false, err
	}
	defer s.Close()
	status, err := s.Query()
	if err != nil {
		return false, err
	}
	switch status.State {
	case svc.Running:
		return true, nil
	case svc.StartPending:
		_, err := waitService(ctx, s, svc.Running)
		return err == nil, err
	case svc.StopPending:
		_, err := waitService(ctx, s, svc.Stopped)
		return false, err
	case svc.Stopped:
		return false, nil
	default:
		return false, errors.New("Agent 服务状态不允许换版")
	}
}

func (app application) windowsStop(ctx context.Context) error {
	s, _, err := app.ownedService(windows.SERVICE_QUERY_STATUS | windows.SERVICE_STOP)
	if err != nil {
		return err
	}
	defer s.Close()
	return stopSCM(ctx, s)
}

func (app application) windowsSelect(version string) error {
	path, err := update.WindowsExecutable(app.paths.root, version)
	if err != nil {
		return err
	}
	s, cfg, err := app.ownedService(windows.SERVICE_QUERY_STATUS | windows.SERVICE_CHANGE_CONFIG)
	if err != nil {
		return err
	}
	defer s.Close()
	command := windows.ComposeCommandLine([]string{path, "_service"})
	if cfg.BinaryPathName == command {
		return nil
	}
	if status, err := s.Query(); err != nil {
		return err
	} else if status.State != svc.Stopped {
		return errors.New("只允许为已停止的 Agent 服务切换可执行路径")
	}
	value, err := windows.UTF16PtrFromString(command)
	if err != nil {
		return err
	}
	return windows.ChangeServiceConfig(s.Handle, windows.SERVICE_NO_CHANGE, windows.SERVICE_NO_CHANGE, windows.SERVICE_NO_CHANGE, value, nil, nil, nil, nil, nil, nil)
}

func (app application) windowsRestart(ctx context.Context) error {
	version, err := update.CurrentWindows(app.paths.root)
	if err != nil {
		return err
	}
	if err := app.windowsStop(ctx); err != nil {
		return err
	}
	if err := app.windowsSelect(version); err != nil {
		return err
	}
	s, _, err := app.ownedService(windows.SERVICE_START | windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return err
	}
	defer s.Close()
	if err := s.Start(); err != nil {
		return err
	}
	if _, err := waitService(ctx, s, svc.Running); err != nil {
		return err
	}
	return app.windowsHealth(ctx, version)
}

func (app application) windowsHealth(ctx context.Context, version string) error {
	path, err := update.WindowsExecutable(app.paths.root, version)
	if err != nil {
		return err
	}
	ctx, cancel := timeout(ctx)
	defer cancel()
	s, _, err := app.ownedService(windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return err
	}
	defer s.Close()
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		status, err := s.Query()
		if err != nil {
			return err
		}
		if status.State == svc.Stopped {
			return errors.New("Agent 服务未就绪并已停止")
		}
		if status.State == svc.Running && status.ProcessId != 0 {
			state, stateErr := readJSON[runningState](app.paths.runtimeState())
			if stateErr == nil && state.PID == int(status.ProcessId) && state.Version == version && sameProcessImage(status.ProcessId, path) && state.PreviewUpdates == (app.previewReleaseURL != "") {
				return nil
			}
		}
		select {
		case <-ctx.Done():
			return errors.New("未确认目标版本的 Agent 服务进程已就绪")
		case <-ticker.C:
		}
	}
}

func sameProcessImage(pid uint32, expected string) bool {
	proc, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(proc)
	var path [1024]uint16
	size := uint32(len(path))
	return windows.QueryFullProcessImageName(proc, 0, &path[0], &size) == nil && strings.EqualFold(filepath.Clean(windows.UTF16ToString(path[:size])), expected)
}
