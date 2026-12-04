package main

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/mu-xiao-tan/t-one/agent/internal/update"
	"github.com/mu-xiao-tan/t-one/agent/internal/winhost"
	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/mgr"
)

const (
	serviceDescription = "T-One host agent (managed by t-one-agent)"
	localService       = `NT AUTHORITY\LocalService`
	updateTask         = `\T-One Agent Update`
)

func (app application) runService(ctx context.Context) error { return app.serve(ctx, nil) }

func (app application) serviceMain(ctx context.Context, args []string) error {
	if len(args) != 0 {
		return errors.New("服务内部入口不接受参数")
	}
	return svc.Run(winhost.ServiceName, daemonHandler{ctx, app})
}

type daemonHandler struct {
	ctx context.Context
	app application
}

func (h daemonHandler) Execute(_ []string, requests <-chan svc.ChangeRequest, states chan<- svc.Status) (bool, uint32) {
	starting := svc.Status{State: svc.StartPending, WaitHint: 15000}
	states <- starting
	// 进程版本和安装选择必须一致；中断时由独立更新器恢复 SCM 路径。
	if err := h.app.managedWindowsImage(); err != nil {
		fmt.Fprintln(h.app.diagnostics, err)
		return true, 1
	}
	ctx, cancel := context.WithCancel(h.ctx)
	defer cancel()
	ready := make(chan struct{}, 1)
	finished := make(chan error, 1)
	go func() {
		finished <- h.app.serve(ctx, func() error { ready <- struct{}{}; return nil })
	}()
	status := starting
	for {
		select {
		case err := <-finished:
			if err != nil {
				fmt.Fprintln(h.app.diagnostics, err)
				return true, 1
			}
			return false, 0
		case <-ready:
			if status.State == svc.StartPending {
				status = svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
				states <- status
			}
		case request, ok := <-requests:
			if !ok {
				cancel()
				<-finished
				return false, 0
			}
			switch request.Cmd {
			case svc.Stop, svc.Shutdown:
				if status.State != svc.StopPending {
					status = svc.Status{State: svc.StopPending, WaitHint: 15000}
					states <- status
					cancel()
				}
			case svc.Interrogate:
				states <- status
			}
		}
	}
}

func openSCM(access uint32) (*mgr.Service, error) {
	manager, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return nil, err
	}
	defer windows.CloseServiceHandle(manager)
	name, err := windows.UTF16PtrFromString(winhost.ServiceName)
	if err != nil {
		return nil, err
	}
	handle, err := windows.OpenService(manager, name, access)
	if err != nil {
		return nil, err
	}
	return &mgr.Service{Name: winhost.ServiceName, Handle: handle}, nil
}

func (app application) ownedService(access uint32) (*mgr.Service, mgr.Config, error) {
	s, err := openSCM(access | windows.SERVICE_QUERY_CONFIG)
	if err != nil {
		return nil, mgr.Config{}, err
	}
	config, err := s.Config()
	if err == nil {
		args, parseErr := windows.DecomposeCommandLine(config.BinaryPathName)
		if parseErr != nil || len(args) != 2 || args[1] != "_service" || config.Description != serviceDescription ||
			config.ServiceType != windows.SERVICE_WIN32_OWN_PROCESS || config.SidType != windows.SERVICE_SID_TYPE_UNRESTRICTED ||
			!strings.EqualFold(config.ServiceStartName, localService) {
			err = errors.New("拒绝操作不属于 T-One Agent 的同名服务")
		} else {
			v := filepath.Base(filepath.Dir(args[0]))
			var expected string
			expected, err = update.WindowsExecutable(app.paths.root, v)
			if err == nil && !strings.EqualFold(args[0], expected) {
				err = errors.New("Agent 服务路径不是受保护的版本路径")
			}
		}
	}
	if err != nil {
		s.Close()
		return nil, mgr.Config{}, err
	}
	return s, config, nil
}

func waitService(ctx context.Context, s *mgr.Service, want svc.State) (svc.Status, error) {
	ticker := time.NewTicker(150 * time.Millisecond)
	defer ticker.Stop()
	for {
		observed, err := s.Query()
		if err != nil || observed.State == want {
			return observed, err
		}
		if want == svc.Running && observed.State == svc.Stopped {
			return observed, fmt.Errorf("Agent 服务启动失败（SCM %d/%d）", observed.Win32ExitCode, observed.ServiceSpecificExitCode)
		}
		select {
		case <-ctx.Done():
			return observed, fmt.Errorf("等待 Agent 服务状态 %d：%w", want, ctx.Err())
		case <-ticker.C:
		}
	}
}

func stopSCM(ctx context.Context, s *mgr.Service) error {
	status, err := s.Query()
	if err != nil || status.State == svc.Stopped {
		return err
	}
	if status.State == svc.StartPending {
		status, err = waitService(ctx, s, svc.Running)
		if status.State == svc.Stopped && err != nil {
			return nil
		}
		if err != nil {
			return err
		}
	}
	if status.State != svc.StopPending {
		if _, err := s.Control(svc.Stop); err != nil && !errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) {
			return err
		}
	}
	_, err = waitService(ctx, s, svc.Stopped)
	return err
}

func (app application) service(ctx context.Context, args []string) error {
	if len(args) != 1 {
		return errors.New("用法：t-one-agent service install|uninstall|start|stop|restart|status")
	}
	op := args[0]
	if op == "status" {
		s, err := openSCM(windows.SERVICE_QUERY_STATUS)
		if err != nil {
			return err
		}
		defer s.Close()
		status, err := s.Query()
		if err != nil {
			return err
		}
		label := map[svc.State]string{svc.Stopped: "stopped", svc.StartPending: "starting", svc.StopPending: "stopping", svc.Running: "running", svc.Paused: "paused"}
		fmt.Fprintf(app.out, "Name=%s\nState=%s\nPID=%d\n", winhost.ServiceName, label[status.State], status.ProcessId)
		return nil
	}
	if err := adminRequired(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	switch op {
	case "install":
		return app.installWindows(ctx)
	case "start", "restart":
		ctl, err := app.controller(ctx)
		if err != nil {
			return err
		}
		if op == "start" {
			active, err := app.windowsRunning(ctx)
			if err != nil {
				return err
			}
			if active {
				fmt.Fprintln(app.out, "服务已运行")
				return nil
			}
		}
		result, err := ctl.Start(ctx)
		if err != nil {
			return err
		}
		if result.Status != "" {
			fmt.Fprintf(app.out, "更新验证：%s %s\n", result.Version, result.Status)
		}
		fmt.Fprintln(app.out, "服务已运行")
		return nil
	case "stop", "uninstall":
		return update.WithWindowsInstallLock(app.paths.root, func() error {
			access := uint32(windows.SERVICE_STOP | windows.SERVICE_QUERY_STATUS)
			if op == "uninstall" {
				access |= windows.DELETE
			}
			s, _, err := app.ownedService(access)
			if op == "uninstall" && errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
				if err := app.removeUpdateTask(ctx); err != nil {
					return err
				}
				fmt.Fprintln(app.out, "系统服务已卸载，本机配置和设备身份保留。")
				return nil
			}
			if err != nil {
				return err
			}
			defer s.Close()
			if op == "uninstall" {
				if err := app.removeUpdateTask(ctx); err != nil {
					return err
				}
			}
			if err := stopSCM(ctx, s); err != nil {
				return err
			}
			if op == "stop" {
				fmt.Fprintln(app.out, "服务已停止")
				return nil
			}
			if err := s.Delete(); err != nil {
				return err
			}
			fmt.Fprintln(app.out, "系统服务已卸载，本机配置和设备身份保留。")
			return nil
		})
	default:
		return errors.New("未知 service 子命令，请运行 t-one-agent help")
	}
}

func (app application) installWindows(ctx context.Context) error {
	if _, err := windowsKernel(app.build); err != nil {
		return err
	}
	if _, err := app.paths.loadIdentity(); err != nil {
		return err
	}
	if _, err := app.paths.loadLocal(); err != nil {
		return err
	}
	for _, dir := range []string{app.paths.root, app.paths.settings} {
		if err := winhost.EnsureDir(dir, winhost.ServiceRead); err != nil {
			return err
		}
	}
	for _, dir := range []string{app.paths.runtime, app.paths.state} {
		if err := winhost.EnsureDir(dir, winhost.ServiceWrite); err != nil {
			return err
		}
	}
	return update.WithWindowsInstallLock(app.paths.root, func() error {
		self, err := os.Executable()
		if err != nil {
			return err
		}
		current, err := update.InstallWindows(app.paths.root, self, app.version, app.build)
		if err != nil {
			return err
		}
		s, config, err := app.ownedService(windows.SERVICE_START | windows.SERVICE_QUERY_STATUS)
		fresh := errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST)
		if fresh {
			path, err := update.WindowsExecutable(app.paths.root, current)
			if err != nil {
				return err
			}
			manager, err := mgr.Connect()
			if err != nil {
				return err
			}
			defer manager.Disconnect()
			s, err = manager.CreateService(winhost.ServiceName, path, mgr.Config{
				Description: serviceDescription, DisplayName: "T-One Agent", StartType: mgr.StartAutomatic,
				ServiceStartName: localService, SidType: windows.SERVICE_SID_TYPE_UNRESTRICTED,
			}, "_service")
			if err != nil {
				return err
			}
		} else if err != nil {
			return err
		} else if config.StartType != mgr.StartAutomatic {
			s.Close()
			return errors.New("现有 Agent 服务未配置开机启动")
		}
		defer s.Close()
		if err := app.ensureUpdateTask(ctx); err != nil {
			return err
		}
		if fresh {
			if err := s.Start(); err != nil {
				return err
			}
		}
		status, err := s.Query()
		if err != nil {
			return err
		}
		if fresh || status.State == svc.Running || status.State == svc.StartPending {
			if _, err := waitService(ctx, s, svc.Running); err != nil {
				return err
			}
			if err := app.windowsHealth(ctx, current); err != nil {
				return err
			}
			fmt.Fprintln(app.out, "服务已运行，已设置开机启动和自动检查更新。")
		} else {
			fmt.Fprintln(app.out, "服务已安装且开机启用；保留当前停止状态。")
		}
		return nil
	})
}

// 任务只交给系统调度器运行固定的受保护更新器，低权限 Agent 无权改动它。
func runTask(ctx context.Context, args ...string) ([]byte, error) {
	system, err := windows.GetSystemDirectory()
	if err != nil {
		return nil, err
	}
	out, err := exec.CommandContext(ctx, filepath.Join(system, "schtasks.exe"), args...).CombinedOutput()
	if err != nil {
		if detail := taskErrorText(out); detail != "" {
			return out, fmt.Errorf("任务计划程序 %s 失败：%s（%w）", args[0], detail, err)
		}
		return out, fmt.Errorf("任务计划程序 %s 失败：%w", args[0], err)
	}
	return out, nil
}

type taskConfig struct {
	Principals []struct {
		User string `xml:"UserId"`
	} `xml:"Principals>Principal"`
	Actions struct {
		Items []taskAction `xml:",any"`
	} `xml:"Actions"`
}

type taskAction struct {
	XMLName   xml.Name
	Command   string `xml:"Command"`
	Arguments string `xml:"Arguments"`
}

func taskText(out []byte) []byte {
	if len(out) >= 4 && (bytes.HasPrefix(out, []byte{0xff, 0xfe}) || out[1] == 0) {
		out = bytes.TrimPrefix(out, []byte{0xff, 0xfe})
		units := make([]uint16, len(out)/2)
		for i := range units {
			units[i] = uint16(out[i*2]) | uint16(out[i*2+1])<<8
		}
		return []byte(string(utf16.Decode(units)))
	}
	return bytes.TrimPrefix(out, []byte{0xef, 0xbb, 0xbf})
}

func taskErrorText(out []byte) string {
	out = taskText(out)
	if len(out) != 0 && !utf8.Valid(out) {
		cp, err := windows.GetConsoleOutputCP()
		if err != nil || cp == 0 {
			cp = 1 // CP_OEMCP：无控制台时使用系统 OEM 代码页。
		}
		decoded := make([]uint16, len(out))
		if n, err := windows.MultiByteToWideChar(cp, 0, &out[0], int32(len(out)), &decoded[0], int32(len(decoded))); err == nil {
			return strings.TrimSpace(string(utf16.Decode(decoded[:n])))
		}
	}
	return strings.TrimSpace(string(out))
}

func taskCharset(charset string, input io.Reader) (io.Reader, error) {
	if strings.EqualFold(charset, "utf-16") || strings.EqualFold(charset, "utf-16le") {
		return input, nil
	}
	return nil, errors.New("任务定义字符编码不受支持")
}

func (app application) validateTask(out []byte) error {
	path, err := update.WindowsUpdater(app.paths.root)
	if err != nil {
		return err
	}
	var config taskConfig
	d := xml.NewDecoder(bytes.NewReader(taskText(out)))
	// schtasks 输出的 UTF-16 已转换成 UTF-8，但 XML 声明仍是原编码。
	d.CharsetReader = taskCharset
	if err := d.Decode(&config); err != nil {
		return fmt.Errorf("无法读取计划任务定义：%w", err)
	}
	actions := config.Actions.Items
	if len(actions) != 1 || actions[0].XMLName.Local != "Exec" || len(config.Principals) != 1 || config.Principals[0].User != "S-1-5-18" ||
		!strings.EqualFold(strings.Trim(actions[0].Command, `"`), path) || actions[0].Arguments != "_auto-update" {
		return errors.New("拒绝操作不属于 T-One Agent 的同名计划任务")
	}
	return nil
}

func (app application) ensureUpdateTask(ctx context.Context) error {
	if output, err := runTask(ctx, "/Query", "/TN", updateTask, "/XML"); err == nil {
		return app.validateTask(output)
	}
	path, err := update.WindowsUpdater(app.paths.root)
	if err != nil {
		return err
	}
	// 不使用 /F；若查询失败不是因为不存在，不准覆盖已有任务。
	if _, err := runTask(ctx, "/Create", "/TN", updateTask, "/RU", "SYSTEM", "/RL", "HIGHEST", "/SC", "MINUTE", "/MO", "1", "/TR", `"`+path+`" _auto-update`); err != nil {
		return err
	}
	out, err := runTask(ctx, "/Query", "/TN", updateTask, "/XML")
	if err != nil {
		return err
	}
	return app.validateTask(out)
}

func (app application) removeUpdateTask(ctx context.Context) error {
	out, err := runTask(ctx, "/Query", "/TN", updateTask, "/XML")
	if err != nil {
		// 用任务文件区分不存在与无法查询，不能因访问错误误报卸载成功。
		system, sysErr := windows.GetSystemDirectory()
		if sysErr == nil {
			_, fileErr := os.Lstat(filepath.Join(system, "Tasks", strings.TrimPrefix(updateTask, `\`)))
			if errors.Is(fileErr, os.ErrNotExist) {
				return nil
			}
		}
		return err
	}
	if err := app.validateTask(out); err != nil {
		return err
	}
	_, err = runTask(ctx, "/Delete", "/TN", updateTask, "/F")
	return err
}
