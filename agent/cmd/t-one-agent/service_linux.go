package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

const daemonUnit = "t-one-agent.service"
const timerUnit = "t-one-agent-update.timer"
const updateUnit = "t-one-agent-update.service"
const updaterName = "t-one-agent-updater"
const managedUnitHeader = "# Managed by t-one-agent\n"

func executable(p paths) string { return filepath.Join(p.root, "current", "t-one-agent") }

func command(ctx context.Context, name string, args ...string) (string, error) {
	// 不依赖调用者传入的 PATH 来选择特权工具。
	path := filepath.Join("/usr/bin", name)
	if name == "useradd" {
		path = "/usr/sbin/useradd"
	}
	out, err := exec.CommandContext(ctx, path, args...).CombinedOutput()
	if err != nil {
		return strings.TrimSpace(string(out)), fmt.Errorf("%s 失败：%w：%s", name, err, strings.TrimSpace(string(out)))
	}
	return strings.TrimSpace(string(out)), nil
}

func serviceValue(ctx context.Context, field string) (string, error) {
	return command(ctx, "systemctl", "show", daemonUnit, "--property", field, "--value")
}

func activeService(ctx context.Context) (bool, error) {
	value, err := serviceValue(ctx, "ActiveState")
	if err != nil {
		return false, err
	}
	switch value {
	case "active":
		return true, nil
	case "inactive", "failed":
		return false, nil
	default:
		return false, fmt.Errorf("服务状态尚未稳定：%s", value)
	}
}

func (app application) service(ctx context.Context, args []string) error {
	if len(args) != 1 {
		return errors.New("用法：t-one-agent service install|uninstall|start|stop|restart|status")
	}
	if args[0] == "status" {
		value, err := command(ctx, "systemctl", "show", daemonUnit, "--property=LoadState,ActiveState,SubState,UnitFileState,MainPID,User")
		if value != "" {
			fmt.Fprintln(app.out, value)
		}
		if err != nil {
			return err
		}
		if strings.Contains(value, "LoadState=not-found") {
			return errors.New("服务尚未安装")
		}
		return nil
	}
	if err := adminRequired(); err != nil {
		return err
	}
	switch args[0] {
	case "install":
		return app.install(ctx)
	case "uninstall":
		return app.uninstall(ctx)
	case "start", "restart":
		return app.startInstalled(ctx, args[0])
	case "stop":
		if _, err := command(ctx, "systemctl", "stop", daemonUnit); err != nil {
			return err
		}
		if active, err := activeService(ctx); err != nil {
			return err
		} else if active {
			return errors.New("服务仍在运行")
		}
		fmt.Fprintln(app.out, "服务已停止")
		return nil
	default:
		return errors.New("未知 service 子命令，请运行 t-one-agent help")
	}
}

func (app application) install(ctx context.Context) error {
	if _, err := app.paths.loadIdentity(); err != nil {
		return err
	}
	if _, err := app.paths.loadLocal(); err != nil {
		return err
	}
	if err := app.ensureAccount(ctx); err != nil {
		return err
	}
	if err := app.installExecutable(); err != nil {
		return err
	}
	observeDocker, reloadDockerHelper, err := app.installDockerObservation(ctx)
	if err != nil {
		return fmt.Errorf("安装 Docker 助手：%w", err)
	}
	for _, name := range []string{daemonUnit, updateUnit, timerUnit} {
		if err := writeUnit(filepath.Join(app.paths.units, name), app.unit(name)); err != nil {
			return err
		}
	}
	if _, err := command(ctx, "systemctl", "daemon-reload"); err != nil {
		return err
	}
	if observeDocker {
		if _, err := command(ctx, "systemctl", "enable", "--now", dockerSocketUnit); err != nil {
			return err
		}
	}
	if _, err := command(ctx, "systemctl", "enable", "--now", daemonUnit, timerUnit); err != nil {
		return err
	}
	if reloadDockerHelper {
		if _, err := command(ctx, "systemctl", "try-restart", dockerServiceUnit); err != nil {
			return err
		}
	}
	if _, err := command(ctx, "systemctl", "is-enabled", daemonUnit, timerUnit); err != nil {
		return err
	}
	if _, err := command(ctx, "systemctl", "is-active", daemonUnit, timerUnit); err != nil {
		return err
	}
	if active, err := activeService(ctx); err != nil {
		return err
	} else if !active {
		return errors.New("安装已执行，但未确认服务在运行")
	}
	fmt.Fprintln(app.out, "服务已运行，已设置开机启动和自动检查更新。")
	return nil
}

func (app application) ensureAccount(ctx context.Context) error {
	if _, err := user.Lookup(serviceAccount); err != nil {
		var absent user.UnknownUserError
		if !errors.As(err, &absent) {
			return err
		}
		if _, err = command(ctx, "useradd", "--system", "--user-group", "--no-create-home", "--shell", "/usr/sbin/nologin", serviceAccount); err != nil {
			return err
		}
	}
	u, err := user.Lookup(serviceAccount)
	if err != nil {
		return err
	}
	if u.Uid == "0" || u.Gid == "0" || u.Username != serviceAccount {
		return errors.New("Agent 必须使用专用非 root 服务账号")
	}
	gid, err := configureDir(app.paths.settings)
	if err != nil {
		return err
	}
	if strconv.Itoa(gid) != u.Gid {
		return errors.New("Agent 专用账号与配置目录服务组不一致")
	}
	for _, name := range []string{app.paths.identity(), app.paths.local()} {
		file, err := os.OpenFile(name, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		err = file.Chown(0, gid)
		if err == nil {
			err = file.Chmod(0640)
		}
		file.Close()
		if err != nil {
			return err
		}
	}
	return nil
}

func (app application) installExecutable() error {
	if app.version == "" || strings.ContainsAny(app.version, "/\\ \t\r\n") || app.version == "." || app.version == ".." {
		return errors.New("构建版本无效")
	}
	if err := makeExecutableDirectory(app.paths.root); err != nil {
		return err
	}
	if err := app.checkUpdateChannel(updaterName, func(marker string) error { return os.Mkdir(marker, 0700) }); err != nil {
		return err
	}
	self, err := os.Executable()
	if err != nil {
		return err
	}
	updater := filepath.Join(app.paths.root, updaterName)
	if _, err := os.Lstat(updater); errors.Is(err, os.ErrNotExist) {
		// 恢复入口独立于 current，候选程序不能启动时仍可回退。
		if err := copyExecutable(self, updater); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	current := filepath.Join(app.paths.root, "current")
	if _, err := os.Readlink(current); err == nil {
		return nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	target := filepath.Join("versions", app.version)
	versions := filepath.Join(app.paths.root, "versions")
	if err := makeExecutableDirectory(versions); err != nil {
		return err
	}
	dir := filepath.Join(versions, app.version)
	if err := makeExecutableDirectory(dir); err != nil {
		return err
	}
	if err := copyExecutable(self, filepath.Join(dir, "t-one-agent")); err != nil {
		return err
	}
	return os.Symlink(target, current)
}

func makeExecutableDirectory(path string) error {
	if err := os.Mkdir(path, 0755); err != nil {
		if !errors.Is(err, os.ErrExist) {
			return err
		}
		info, err := os.Lstat(path)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			return fmt.Errorf("Agent 安装路径不是目录：%s", path)
		}
		return nil
	}
	// 安装者的 umask 不能阻止低权限服务遍历新建的程序目录。
	return os.Chmod(path, 0755)
}

func copyExecutable(source, dest string) error {
	from, err := os.Open(source)
	if err != nil {
		return err
	}
	defer from.Close()
	file, err := os.CreateTemp(filepath.Dir(dest), ".install-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if _, err := io.Copy(file, from); err != nil {
		return err
	}
	if err := file.Chmod(0755); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), dest)
}

func writeUnit(path, body string) error {
	if old, err := os.ReadFile(path); err == nil {
		if !strings.HasPrefix(string(old), managedUnitHeader) {
			return errors.New("拒绝覆盖非 T-One Agent 管理的服务单元")
		}
		if string(old) == body {
			return nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	file, err := os.CreateTemp(filepath.Dir(path), ".t-one-agent-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := file.Chmod(0644); err != nil {
		return err
	}
	if _, err := file.WriteString(body); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), path)
}

func (app application) unit(name string) string {
	bin := executable(app.paths)
	switch name {
	case daemonUnit:
		return managedUnitHeader + fmt.Sprintf(`[Unit]
Description=T-One host agent
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=60
StartLimitBurst=5

[Service]
Type=notify
NotifyAccess=main
TimeoutStartSec=30
ExecStart=%s run
User=%s
Group=%s
RuntimeDirectory=t-one-agent
RuntimeDirectoryMode=0750
StateDirectory=t-one-agent
StateDirectoryMode=0750
UMask=0027
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
`, bin, serviceAccount, serviceAccount)
	case updateUnit:
		return managedUnitHeader + fmt.Sprintf(`[Unit]
Description=T-One Agent signed update
After=network-online.target

[Service]
Type=oneshot
ExecStart=%s _auto-update
UMask=0077
NoNewPrivileges=yes
ProtectHome=yes
PrivateTmp=yes
TimeoutStartSec=5min
`, filepath.Join(app.paths.root, updaterName))
	case timerUnit:
		return managedUnitHeader + `[Unit]
Description=Check assigned T-One Agent update

[Timer]
OnBootSec=45s
OnUnitActiveSec=60s
RandomizedDelaySec=10s
Unit=t-one-agent-update.service

[Install]
WantedBy=timers.target
`
	}
	panic("unknown agent unit")
}

func (app application) uninstall(ctx context.Context) error {
	for _, name := range []string{dockerSocketUnit, dockerServiceUnit, timerUnit, updateUnit, daemonUnit} {
		if name == dockerSocketUnit || name == dockerServiceUnit {
			owned, err := app.ownsDockerUnit(name)
			if err != nil {
				return err
			}
			if !owned {
				continue
			}
		}
		file := filepath.Join(app.paths.units, name)
		data, err := os.ReadFile(file)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		if !strings.HasPrefix(string(data), managedUnitHeader) {
			return errors.New("拒绝卸载非 T-One Agent 管理的服务单元")
		}
		args := []string{"stop", name}
		if name == daemonUnit || name == timerUnit || name == dockerSocketUnit {
			args = []string{"disable", "--now", name}
		}
		if _, err := command(ctx, "systemctl", args...); err != nil {
			return err
		}
		if err := os.Remove(file); err != nil {
			return err
		}
	}
	if _, err := command(ctx, "systemctl", "daemon-reload"); err != nil {
		return err
	}
	fmt.Fprintln(app.out, "系统服务已卸载，本机配置和设备身份保留。")
	return nil
}
