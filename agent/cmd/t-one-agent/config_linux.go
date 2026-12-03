package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"syscall"
)

const (
	serviceAccount = "t-one-agent"
	serviceLabel   = " systemd "
)

func systemPaths() (paths, error) {
	return paths{"/opt/t-one-agent", "/etc/t-one-agent", "/run/t-one-agent", "/var/lib/t-one-agent", "/etc/systemd/system"}, nil
}

func adminRequired() error {
	if os.Geteuid() != 0 {
		return errors.New("此操作需要本机管理员权限")
	}
	return nil
}

func configureDir(dir string) (int, error) {
	gid := 0 // 登录可以先于服务安装；安装后将文件交给实际服务组。
	group, err := user.LookupGroup(serviceAccount)
	if err == nil {
		gid, err = strconv.Atoi(group.Gid)
		if err != nil {
			return 0, err
		}
	} else {
		var unknown user.UnknownGroupError
		if !errors.As(err, &unknown) {
			return 0, err
		}
	}
	if err := os.MkdirAll(dir, 0750); err != nil {
		return 0, err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return 0, err
	}
	if !info.IsDir() {
		return 0, errors.New("系统配置目录不是普通目录")
	}
	if err := os.Chown(dir, 0, gid); err != nil {
		return 0, err
	}
	if err := os.Chmod(dir, 0750); err != nil {
		return 0, err
	}
	return gid, nil
}

func openJSON(filename string) (*os.File, error) {
	file, err := os.OpenFile(filename, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err == nil && !info.Mode().IsRegular() {
		err = errors.New("配置或状态必须是普通文件")
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func openSettingsFile(filename string) (*os.File, error) { return openJSON(filename) }

func createJSONTemp(dir string, gid int, mode os.FileMode) (*os.File, error) {
	file, err := os.CreateTemp(dir, ".agent-*")
	if err != nil {
		return nil, err
	}
	if gid >= 0 {
		err = file.Chown(0, gid)
	}
	if err == nil {
		err = file.Chmod(mode)
	}
	if err != nil {
		file.Close()
		os.Remove(file.Name())
		return nil, err
	}
	return file, nil
}

func replaceJSON(from, to string, _ int) error {
	if err := os.Rename(from, to); err != nil {
		return err
	}
	parent, err := os.Open(filepath.Dir(to))
	if err != nil {
		return err
	}
	defer parent.Close()
	return parent.Sync()
}

func isProcessRunning(pid int) bool {
	if pid <= 0 {
		return false
	}
	err := syscall.Kill(pid, 0)
	return err == nil || err == syscall.EPERM
}

func (app application) runService(ctx context.Context) error {
	// systemd 将 RuntimeDirectory 交给服务账号；前台模式不写入。
	if os.Getenv("INVOCATION_ID") == "" || os.Getenv("RUNTIME_DIRECTORY") != app.paths.runtime {
		return app.serve(ctx, nil)
	}
	return app.serve(ctx, func() error {
		if err := notifyReady(); err != nil {
			return fmt.Errorf("无法通知 systemd 服务已就绪：%w", err)
		}
		return nil
	})
}

func (app application) serviceMain(context.Context, []string) error {
	return errors.New("未知命令，请运行 t-one-agent help")
}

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
