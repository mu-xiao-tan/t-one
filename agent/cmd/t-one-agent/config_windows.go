package main

import (
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"

	"github.com/mu-xiao-tan/t-one/agent/internal/winhost"
	"golang.org/x/sys/windows"
)

const serviceLabel = " Windows "

func systemPaths() (paths, error) {
	root, err := winhost.SystemPaths()
	if err != nil {
		return paths{}, err
	}
	return paths{
		root:     root,
		settings: filepath.Join(root, "settings"),
		runtime:  filepath.Join(root, "runtime"),
		state:    filepath.Join(root, "state"),
	}, nil
}

func adminRequired() error {
	// GetCurrentProcessToken 的伪句柄不支持 Windows Server 2008 R2。
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token); err != nil {
		return fmt.Errorf("无法检查本机管理员权限：%w", err)
	}
	defer token.Close()
	if !token.IsElevated() {
		return errors.New("此操作需要提升的本机管理员权限，请以管理员身份运行")
	}
	return nil
}

func configureDir(dir string) (int, error) {
	if err := winhost.EnsureDir(filepath.Dir(dir), winhost.ServiceRead); err != nil {
		return 0, err
	}
	return 0, winhost.EnsureDir(dir, winhost.ServiceRead)
}

func openJSON(filename string) (*os.File, error) { return winhost.OpenRuntimeRead(filename) }

func openSettingsFile(filename string) (*os.File, error) {
	if err := winhost.ValidateDir(filepath.Dir(filename), winhost.ServiceRead); err != nil {
		return nil, err
	}
	return winhost.OpenProtectedRead(filename, winhost.ServiceRead)
}

func createJSONTemp(dir string, gid int, _ os.FileMode) (*os.File, error) {
	access := winhost.ServiceWrite
	if gid >= 0 {
		access = winhost.ServiceRead
	}
	if err := winhost.ValidateDir(dir, access); err != nil {
		return nil, err
	}
	return os.CreateTemp(dir, ".agent-*")
}

func replaceJSON(from, to string, gid int) error {
	if gid >= 0 {
		if err := winhost.ProtectFile(from, winhost.ServiceRead); err != nil {
			return fmt.Errorf("无法保护本机配置文件：%w", err)
		}
	}
	return winhost.ReplaceFile(from, to)
}

func isProcessRunning(pid int) bool {
	if pid <= 0 || uint64(pid) > math.MaxUint32 {
		return false
	}
	process, err := windows.OpenProcess(windows.SYNCHRONIZE, false, uint32(pid))
	if err != nil {
		return errors.Is(err, windows.ERROR_ACCESS_DENIED)
	}
	defer windows.CloseHandle(process)
	status, err := windows.WaitForSingleObject(process, 0)
	return err == nil && status == uint32(windows.WAIT_TIMEOUT)
}
