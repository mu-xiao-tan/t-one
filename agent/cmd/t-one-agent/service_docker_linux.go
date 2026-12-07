package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

const (
	dockerServiceUnit  = "t-one-agent-docker.service"
	dockerSocketUnit   = "t-one-agent-docker.socket"
	dockerServiceUser  = "t-one-agent-docker"
	dockerEngineSocket = "/var/run/docker.sock"
)

// 管理式观察仅连接系统 Docker；已有管理员配置继续由原助手处理。
func (app application) installDockerObservation(ctx context.Context) (bool, error) {
	if _, err := os.Lstat(dockerHelperConfig); err == nil {
		fmt.Fprintln(app.out, "保留管理员配置的 Docker 助手。")
		return false, nil
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	var created []string
	for _, unit := range [...]string{dockerServiceUnit, dockerSocketUnit} {
		owned, err := app.ownsDockerUnit(unit)
		if err != nil {
			return false, err
		}
		if owned {
			continue
		}
		name := filepath.Join(app.paths.units, unit)
		if _, err := os.Lstat(name); err == nil {
			fmt.Fprintln(app.out, "保留非安装器管理的 Docker 助手单元。")
			return false, nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return false, err
		}
		fragment, err := command(ctx, "systemctl", "show", unit, "--property=FragmentPath", "--value")
		if err != nil {
			return false, err
		}
		if fragment != "" {
			fmt.Fprintln(app.out, "保留非安装器管理的 Docker 助手单元。")
			return false, nil
		}
		created = append(created, name)
	}
	if len(created) == 0 {
		return true, nil
	}
	if _, err := user.Lookup(dockerServiceUser); err == nil {
		return false, errors.New("Docker 助手的动态账号名称已被占用")
	} else if _, absent := err.(user.UnknownUserError); !absent {
		return false, err
	}
	if _, err := user.LookupGroup(dockerServiceUser); err == nil {
		return false, errors.New("Docker 助手的动态组名称已被占用")
	} else if _, absent := err.(user.UnknownGroupError); !absent {
		return false, err
	}
	// 即使 Docker 还未启动，也能用已安装 Docker 的系统组安装观察入口。
	group, err := user.LookupGroup("docker")
	if _, absent := err.(user.UnknownGroupError); absent {
		return false, nil
	} else if err != nil {
		return false, err
	}
	gid, err := strconv.ParseUint(group.Gid, 10, 32)
	if err != nil || gid == 0 {
		return false, errors.New("Docker 系统组无效")
	}
	if _, err := os.Stat(dockerBinary); errors.Is(err, os.ErrNotExist) {
		return false, nil
	} else if err != nil {
		return false, err
	}
	if info, err := os.Lstat(dockerEngineSocket); err == nil {
		stat, ok := info.Sys().(*syscall.Stat_t)
		if !ok || stat.Uid != 0 || stat.Gid != uint32(gid) || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm()&0007 != 0 {
			fmt.Fprintln(app.out, "Docker socket 不符合系统 Docker 的观察条件，保持原配置。")
			return false, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, err
	}
	for i, name := range created {
		if err := writeUnit(name, app.dockerUnit(filepath.Base(name), group.Name)); err != nil {
			for _, written := range created[:i] {
				err = errors.Join(err, os.Remove(written))
			}
			return false, err
		}
	}
	return true, nil
}

func (app application) ownsDockerUnit(name string) (bool, error) {
	path := filepath.Join(app.paths.units, name)
	info, err := os.Lstat(path)
	if errors.Is(err, os.ErrNotExist) {
		return false, nil
	}
	if err != nil || !info.Mode().IsRegular() {
		return false, err
	}
	data, err := os.ReadFile(path)
	return strings.HasPrefix(string(data), managedUnitHeader), err
}

func (app application) dockerUnit(name, group string) string {
	if name == dockerSocketUnit {
		return managedUnitHeader + fmt.Sprintf(`[Unit]
Description=T-One Agent Docker observation socket
PartOf=%s

[Socket]
ListenStream=%s
SocketUser=root
SocketGroup=%s
SocketMode=0660
RemoveOnStop=yes

[Install]
WantedBy=%s
`, daemonUnit, dockerHelperSocket, serviceAccount, daemonUnit)
	}
	return managedUnitHeader + fmt.Sprintf(`[Unit]
Description=T-One Agent Docker observation helper
PartOf=%s
Requisite=%s
BindsTo=%s
After=%s %s

[Service]
DynamicUser=yes
User=%s
SupplementaryGroups=%s
ExecStart=%s docker-helper --managed-observe
Environment=HOME=/nonexistent
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateDevices=yes
PrivateTmp=yes
RestrictAddressFamilies=AF_UNIX
`, daemonUnit, daemonUnit, dockerSocketUnit, dockerSocketUnit, daemonUnit, dockerServiceUser, group, executable(app.paths))
}
