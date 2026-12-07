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

// 系统级换版只在本机显式启用；已有管理员自管单元不接管。
func (app application) installDockerObservation(ctx context.Context) (bool, bool, error) {
	system := false
	if _, err := os.Lstat(dockerHelperConfig); err == nil {
		if err := trustedDockerPath(dockerHelperConfig, false); err != nil {
			return false, false, err
		}
		cfg, err := readJSON[dockerHelperConfigFile](dockerHelperConfig)
		if err != nil {
			return false, false, err
		}
		if cfg.Mode != dockerSystemMode {
			fmt.Fprintln(app.out, "保留管理员配置的 Docker 助手。")
			return false, false, nil
		}
		if _, err := loadDockerHelperConfig(true); err != nil {
			return false, false, err
		}
		system = true
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, false, err
	}
	var pending []string
	created := make(map[string]bool, 2)
	serviceOwned := false
	for _, unit := range [...]string{dockerServiceUnit, dockerSocketUnit} {
		owned, err := app.ownsDockerUnit(unit)
		if err != nil {
			return false, false, err
		}
		if owned {
			if unit == dockerServiceUnit {
				serviceOwned = true
				pending = append(pending, filepath.Join(app.paths.units, unit))
			}
			continue
		}
		name := filepath.Join(app.paths.units, unit)
		if _, err := os.Lstat(name); err == nil {
			fmt.Fprintln(app.out, "保留非安装器管理的 Docker 助手单元。")
			return false, false, nil
		} else if !errors.Is(err, os.ErrNotExist) {
			return false, false, err
		}
		fragment, err := command(ctx, "systemctl", "show", unit, "--property=FragmentPath", "--value")
		if err != nil {
			return false, false, err
		}
		if fragment != "" {
			fmt.Fprintln(app.out, "保留非安装器管理的 Docker 助手单元。")
			return false, false, nil
		}
		created[name] = true
		pending = append(pending, name)
	}
	// 已激活的动态账号只在复用原有受管服务时允许。
	if !serviceOwned {
		if _, err := user.Lookup(dockerServiceUser); err == nil {
			return false, false, errors.New("Docker 助手的动态账号名称已被占用")
		} else if _, absent := err.(user.UnknownUserError); !absent {
			return false, false, err
		}
		if _, err := user.LookupGroup(dockerServiceUser); err == nil {
			return false, false, errors.New("Docker 助手的动态组名称已被占用")
		} else if _, absent := err.(user.UnknownGroupError); !absent {
			return false, false, err
		}
	}
	// 即使 Docker 还未启动，也能用已安装 Docker 的系统组安装观察入口。
	group, err := user.LookupGroup("docker")
	if _, absent := err.(user.UnknownGroupError); absent {
		return false, false, nil
	} else if err != nil {
		return false, false, err
	}
	gid, err := strconv.ParseUint(group.Gid, 10, 32)
	if err != nil || gid == 0 {
		return false, false, errors.New("Docker 系统组无效")
	}
	if _, err := os.Stat(dockerBinary); errors.Is(err, os.ErrNotExist) {
		return false, false, nil
	} else if err != nil {
		return false, false, err
	}
	if info, err := os.Lstat(dockerEngineSocket); err == nil {
		stat, ok := info.Sys().(*syscall.Stat_t)
		if !ok || stat.Uid != 0 || stat.Gid != uint32(gid) || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm()&0007 != 0 {
			fmt.Fprintln(app.out, "Docker socket 不符合系统 Docker 的观察条件，保持原配置。")
			return false, false, nil
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return false, false, err
	}
	var written []string
	for _, name := range pending {
		body := app.dockerUnit(filepath.Base(name), group.Name, system)
		if old, err := os.ReadFile(name); err == nil && string(old) == body {
			continue
		}
		if err := writeUnit(name, body); err != nil {
			for _, path := range written {
				err = errors.Join(err, os.Remove(path))
			}
			return false, false, err
		}
		if created[name] {
			written = append(written, name)
		}
	}
	return true, serviceOwned, nil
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

func (app application) dockerUnit(name, group string, system bool) string {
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
	mode := "Environment=HOME=/nonexistent\nRestrictAddressFamilies=AF_UNIX\n"
	if system {
		mode = "Environment=T_ONE_DOCKER_SYSTEM_MANAGED=1 HOME=" + dockerHelperState + "\n" +
			"StateDirectory=t-one-agent-docker\nStateDirectoryMode=0700\nTimeoutStopSec=15min\n" +
			"RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK\n"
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
%sUMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateDevices=yes
PrivateTmp=yes
`, daemonUnit, daemonUnit, dockerSocketUnit, dockerSocketUnit, daemonUnit, dockerServiceUser, group, executable(app.paths), mode)
}
