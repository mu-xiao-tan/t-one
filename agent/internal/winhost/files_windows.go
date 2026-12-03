package winhost

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/windows"
)

const ServiceName = "TOneAgent"

var resolveSystemPaths = sync.OnceValues(findSystemPaths)

// SystemPaths 返回本机 Program Files 下固定的应用根目录，不读取调用者提供的存储路径。
func SystemPaths() (string, error) { return resolveSystemPaths() }

func findSystemPaths() (string, error) {
	programFiles, err := windows.KnownFolderPath(windows.FOLDERID_ProgramFiles, windows.KF_FLAG_DEFAULT_PATH|windows.KF_FLAG_DONT_VERIFY)
	if err != nil {
		return "", fmt.Errorf("无法定位系统 Program Files：%w", err)
	}
	volume := filepath.VolumeName(programFiles)
	if !filepath.IsAbs(programFiles) || len(volume) != 2 || volume[1] != ':' {
		return "", errors.New("系统 Program Files 必须位于本机驱动器")
	}
	drive, err := windows.UTF16PtrFromString(volume + `\`)
	if err != nil || windows.GetDriveType(drive) != windows.DRIVE_FIXED {
		return "", errors.New("系统 Program Files 必须位于本机固定驱动器")
	}
	return filepath.Join(programFiles, "T-One Agent"), nil
}

const shareAll = windows.FILE_SHARE_READ | windows.FILE_SHARE_WRITE | windows.FILE_SHARE_DELETE

func filePath(path string) (*uint16, error) {
	// Win32 的冒号可选择 NTFS 备用流；受保护文件只使用普通数据流。
	if strings.Contains(path[len(filepath.VolumeName(path)):], ":") {
		return nil, errors.New("不允许访问备用数据流")
	}
	return windows.UTF16PtrFromString(path)
}

func openHandle(path string, access uint32, dir bool) (windows.Handle, error) {
	name, err := filePath(path)
	if err != nil {
		return windows.InvalidHandle, err
	}
	handle, err := windows.CreateFile(name, access, shareAll, nil, windows.OPEN_EXISTING,
		windows.FILE_FLAG_OPEN_REPARSE_POINT|windows.FILE_FLAG_BACKUP_SEMANTICS|windows.SECURITY_SQOS_PRESENT|windows.SECURITY_ANONYMOUS, 0)
	if err != nil {
		return windows.InvalidHandle, err
	}
	if err := inspectHandle(handle, dir); err != nil {
		windows.CloseHandle(handle)
		return windows.InvalidHandle, err
	}
	return handle, nil
}

func inspectHandle(handle windows.Handle, dir bool) error {
	kind, err := windows.GetFileType(handle)
	if err == nil && kind != windows.FILE_TYPE_DISK {
		err = errors.New("路径不是磁盘文件系统对象")
	}
	if err == nil {
		var info windows.ByHandleFileInformation
		err = windows.GetFileInformationByHandle(handle, &info)
		if err == nil && (info.FileAttributes&windows.FILE_ATTRIBUTE_REPARSE_POINT != 0 ||
			(info.FileAttributes&windows.FILE_ATTRIBUTE_DIRECTORY != 0) != dir ||
			(!dir && info.NumberOfLinks != 1)) {
			err = errors.New("拒绝重解析点、硬链接或错误类型的文件系统对象")
		}
	}
	return err
}

// OpenRead 打开单链接普通文件，不跟随最终路径的重解析点；调用者须信任其上级目录。
func OpenRead(path string) (*os.File, error) {
	return openRead(path, nil)
}

// OpenProtectedRead 读取与 ACL 检查同一个文件句柄；调用者须先验证其上级目录。
func OpenProtectedRead(path string, access Access) (*os.File, error) {
	return openRead(path, &access)
}

func openRead(path string, policy *Access) (*os.File, error) {
	handle, err := openHandle(path, windows.GENERIC_READ, false)
	if err != nil {
		return nil, &os.PathError{Op: "打开文件", Path: path, Err: err}
	}
	if policy != nil {
		if err := checkACL(handle, *policy, false); err != nil {
			windows.CloseHandle(handle)
			return nil, &os.PathError{Op: "检查文件权限", Path: path, Err: err}
		}
	}
	return os.NewFile(uintptr(handle), path), nil
}

// ValidateFile 检查普通文件的所有者与 DACL，不修改文件。
func ValidateFile(path string, access Access) error {
	file, err := OpenProtectedRead(path, access)
	if err != nil {
		return err
	}
	return file.Close()
}

// ProtectFile 为受保护目录中由调用者新建的普通文件设置所有者和 DACL。
func ProtectFile(path string, access Access) error {
	err := protectFile(path, access)
	if err != nil {
		return &os.PathError{Op: "保护文件", Path: path, Err: err}
	}
	return nil
}

func protectFile(path string, access Access) error {
	owner, err := privilegedOwner()
	if err != nil {
		return err
	}
	sd, err := descriptor(access, false)
	if err != nil {
		return err
	}
	acl, _, err := sd.DACL()
	if err != nil {
		return err
	}
	handle, err := openHandle(path, windows.WRITE_OWNER|windows.WRITE_DAC|windows.FILE_READ_ATTRIBUTES, false)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)
	return windows.SetSecurityInfo(handle, windows.SE_FILE_OBJECT,
		windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
		owner, nil, acl, nil)
}

// ReplaceFile 在同一卷上发布已同步的文件，不复制、不先删除旧文件；调用者须信任两个上级目录。
func ReplaceFile(from, to string) error {
	src, err := filePath(from)
	if err != nil {
		return err
	}
	dst, err := filePath(to)
	if err != nil {
		return err
	}
	// 旧版 Windows 即使共享删除，也可能暂拒绝覆盖正被读取的目标；始终保留原子替换。
	for attempt := 0; ; attempt++ {
		err = windows.MoveFileEx(src, dst, windows.MOVEFILE_REPLACE_EXISTING|windows.MOVEFILE_WRITE_THROUGH)
		if err == nil {
			return nil
		}
		if attempt == 5 || (err != windows.ERROR_SHARING_VIOLATION && err != windows.ERROR_ACCESS_DENIED) {
			return &os.LinkError{Op: "替换文件", Old: from, New: to, Err: err}
		}
		time.Sleep(10 * time.Millisecond)
	}
}
