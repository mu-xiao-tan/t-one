package winhost

import (
	"crypto/sha1"
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Access 指定 Administrators 和 SYSTEM 以外授予 TOneAgent 服务 SID 的访问权限。
type Access uint8

const (
	Private Access = iota
	ServiceRead
	ServiceWrite
)

const (
	inherit     = windows.OBJECT_INHERIT_ACE | windows.CONTAINER_INHERIT_ACE
	fileFull    = windows.STANDARD_RIGHTS_REQUIRED | windows.SYNCHRONIZE | 0x1ff
	deleteChild = 0x40 // FILE_DELETE_CHILD
)

func serviceSID(name string) string {
	// SCM 使用大写服务名的 UTF-16LE 编码（不含 NUL），依次将 SHA-1 的五个
	// 小端 DWORD 用作 S-1-5-80 的子权限。登录不依赖 SCM 中已注册该服务。
	// https://learn.microsoft.com/en-us/archive/blogs/voy/per-service-sid
	chars := utf16.Encode([]rune(strings.ToUpper(name)))
	data := make([]byte, 2*len(chars))
	for i, char := range chars {
		binary.LittleEndian.PutUint16(data[2*i:], char)
	}
	hash := sha1.Sum(data) // SCM 的 SID 派生算法，不用于签名验证。
	return fmt.Sprintf("S-1-5-80-%d-%d-%d-%d-%d",
		binary.LittleEndian.Uint32(hash[:]), binary.LittleEndian.Uint32(hash[4:]),
		binary.LittleEndian.Uint32(hash[8:]), binary.LittleEndian.Uint32(hash[12:]),
		binary.LittleEndian.Uint32(hash[16:]))
}

var agentSID = sync.OnceValue(func() string { return serviceSID(ServiceName) })
var installerSID = sync.OnceValue(func() string { return serviceSID("TrustedInstaller") })

func serviceRights(access Access) uint32 {
	switch access {
	case ServiceRead:
		return windows.FILE_GENERIC_READ | windows.FILE_GENERIC_EXECUTE
	case ServiceWrite:
		return windows.FILE_GENERIC_READ | windows.FILE_GENERIC_WRITE | windows.FILE_TRAVERSE | deleteChild
	default:
		return 0
	}
}

func descriptor(access Access, dir bool) (*windows.SECURITY_DESCRIPTOR, error) {
	if access > ServiceWrite {
		return nil, errors.New("无效的 Agent 存储访问策略")
	}
	flags := ""
	if dir {
		flags = "OICI"
	}
	sddl := fmt.Sprintf("D:P(A;%s;FA;;;SY)(A;%s;FA;;;BA)", flags, flags)
	if rights := serviceRights(access); rights != 0 {
		sddl += fmt.Sprintf("(A;%s;0x%x;;;%s)", flags, rights, agentSID())
	}
	return windows.SecurityDescriptorFromString(sddl)
}

func aclInfo(handle windows.Handle) (*windows.SECURITY_DESCRIPTOR, *windows.SID, *windows.ACL, error) {
	sd, err := windows.GetSecurityInfo(handle, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return nil, nil, nil, err
	}
	owner, _, err := sd.Owner()
	if err != nil {
		return nil, nil, nil, err
	}
	acl, _, err := sd.DACL()
	if err != nil {
		return nil, nil, nil, err
	}
	if owner == nil || acl == nil {
		return nil, nil, nil, errors.New("文件系统对象缺少所有者或受限 DACL")
	}
	return sd, owner, acl, nil
}

func trustedOwner(sid *windows.SID) bool {
	return sid.IsWellKnown(windows.WinLocalSystemSid) || sid.IsWellKnown(windows.WinBuiltinAdministratorsSid)
}

var privilegedOwner = sync.OnceValues(func() (*windows.SID, error) {
	// 计划任务以 SYSTEM 创建对象，交互管理员则用 Administrators 作为所有者。
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token); err != nil {
		return nil, err
	}
	defer token.Close()
	user, err := token.GetTokenUser()
	if err != nil {
		return nil, err
	}
	if user.User.Sid.IsWellKnown(windows.WinLocalSystemSid) {
		return windows.CreateWellKnownSid(windows.WinLocalSystemSid)
	}
	return windows.CreateWellKnownSid(windows.WinBuiltinAdministratorsSid)
})

func checkedACE(acl *windows.ACL, i uint32) (*windows.ACCESS_ALLOWED_ACE, error) {
	var ace *windows.ACCESS_ALLOWED_ACE
	if err := windows.GetAce(acl, i, &ace); err != nil {
		return nil, err
	}
	return ace, nil
}

func checkACL(handle windows.Handle, access Access, dir bool) error {
	return checkFileACL(handle, access, dir, false)
}

func checkFileACL(handle windows.Handle, access Access, dir, runtimeOwner bool) error {
	if access > ServiceWrite {
		return errors.New("无效的 Agent 存储访问策略")
	}
	sd, owner, acl, err := aclInfo(handle)
	if err != nil {
		return err
	}
	control, _, err := sd.Control()
	if err != nil {
		return err
	}
	ownerOK := trustedOwner(owner) || runtimeOwner && owner.String() == agentSID()
	if !ownerOK || dir && control&windows.SE_DACL_PROTECTED == 0 {
		return errors.New("Agent 存储的所有者或 DACL 继承保护不符合要求")
	}
	if runtimeOwner && control&windows.SE_DACL_PROTECTED != 0 {
		return errors.New("Agent 状态文件的 DACL 必须继承自其服务目录")
	}

	wantFlags := uint8(0)
	if dir {
		wantFlags = inherit
	}
	needService := serviceRights(access)
	var system, admins, service bool
	for i := uint32(0); i < uint32(acl.AceCount); i++ {
		ace, err := checkedACE(acl, i)
		if err != nil {
			return err
		}
		flags := ace.Header.AceFlags
		if runtimeOwner && flags&windows.INHERITED_ACE == 0 {
			return errors.New("Agent 状态文件存在非继承的权限条目")
		}
		if !dir {
			flags &^= windows.INHERITED_ACE
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || flags != wantFlags {
			return errors.New("Agent 存储存在意外的权限条目")
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		switch {
		case sid.IsWellKnown(windows.WinLocalSystemSid) && !system && uint32(ace.Mask) == fileFull:
			system = true
		case sid.IsWellKnown(windows.WinBuiltinAdministratorsSid) && !admins && uint32(ace.Mask) == fileFull:
			admins = true
		case needService != 0 && !service && uint32(ace.Mask) == needService && sid.String() == agentSID():
			service = true
		default:
			return errors.New("Agent 存储存在不符合策略的访问权限")
		}
	}
	if !system || !admins || (needService != 0 && !service) {
		return errors.New("Agent 存储缺少必需的访问权限")
	}
	return nil
}

// EnsureDir 使用受保护 DACL 原子创建目录；现有目录必须已满足访问策略。
func EnsureDir(path string, access Access) error { return checkedDir(path, access, true) }

// ValidateDir 检查路径和上级目录，不创建目录，也不修复其权限。
func ValidateDir(path string, access Access) error { return checkedDir(path, access, false) }

// OpenRuntimeRead 从已验证的服务目录句柄相对打开文件，避免在检查后重新解析可写目录。
func OpenRuntimeRead(path string) (*os.File, error) {
	return openRuntimeFile(path, windows.FILE_GENERIC_READ, shareAll, windows.FILE_OPEN, nil, false)
}

func openRuntimeFile(path string, access, sharing, disposition uint32, security *windows.SECURITY_DESCRIPTOR, owned bool) (*os.File, error) {
	dir, base := filepath.Split(path)
	if base == "" || base == "." || base == ".." || strings.ContainsAny(base, `:\/`) {
		return nil, &os.PathError{Op: "打开 Agent 状态文件", Path: path, Err: windows.ERROR_INVALID_NAME}
	}
	handle, err := openCheckedDir(dir, ServiceWrite, false)
	if err != nil {
		return nil, &os.PathError{Op: "检查 Agent 目录", Path: dir, Err: err}
	}
	defer windows.CloseHandle(handle)
	return openRuntimeFileIn(handle, path, base, access, sharing, disposition, security, owned)
}

func openRuntimeFileIn(dir windows.Handle, path, base string, access, sharing, disposition uint32, security *windows.SECURITY_DESCRIPTOR, owned bool) (*os.File, error) {
	name, err := windows.NewNTUnicodeString(base)
	if err != nil {
		return nil, &os.PathError{Op: "打开 Agent 状态文件", Path: path, Err: err}
	}
	attrs := windows.OBJECT_ATTRIBUTES{RootDirectory: dir, ObjectName: name, Attributes: windows.OBJ_CASE_INSENSITIVE, SecurityDescriptor: security}
	attrs.Length = uint32(unsafe.Sizeof(attrs))
	var file windows.Handle
	var status windows.IO_STATUS_BLOCK
	// 文件类型、重解析点和硬链接检查需要读取属性，即使调用者只写内容。
	err = windows.NtCreateFile(&file, access|windows.FILE_READ_ATTRIBUTES, &attrs, &status, nil, 0, sharing,
		disposition, windows.FILE_NON_DIRECTORY_FILE|windows.FILE_OPEN_REPARSE_POINT|windows.FILE_SYNCHRONOUS_IO_NONALERT, 0, 0)
	if err != nil {
		if status, ok := err.(windows.NTStatus); ok {
			err = status.Errno()
		}
		return nil, &os.PathError{Op: "打开 Agent 状态文件", Path: path, Err: err}
	}
	if err := inspectHandle(file, false); err != nil {
		windows.CloseHandle(file)
		return nil, &os.PathError{Op: "检查 Agent 状态文件", Path: path, Err: err}
	}
	if owned {
		if err := checkFileACL(file, ServiceWrite, false, true); err != nil {
			windows.CloseHandle(file)
			return nil, &os.PathError{Op: "检查 Agent 状态文件权限", Path: path, Err: err}
		}
	}
	return os.NewFile(uintptr(file), path), nil
}

func checkedDir(path string, access Access, create bool) error {
	handle, err := openCheckedDir(path, access, create)
	if err != nil {
		return &os.PathError{Op: "检查 Agent 目录", Path: path, Err: err}
	}
	return windows.CloseHandle(handle)
}

func openCheckedDir(path string, access Access, create bool) (windows.Handle, error) {
	root, err := SystemPaths()
	if err != nil {
		return windows.InvalidHandle, err
	}
	path = filepath.Clean(path)
	rel, err := filepath.Rel(root, path)
	if err != nil || rel == ".." || strings.HasPrefix(rel, `..\`) {
		return windows.InvalidHandle, errors.New("目录必须位于 Agent 安装根目录内")
	}
	switch strings.ToLower(rel) {
	case ".", "settings":
		if access != ServiceRead {
			return windows.InvalidHandle, errors.New("安装根目录和配置目录只允许服务读取")
		}
	case "runtime", "state":
		if access != ServiceWrite {
			return windows.InvalidHandle, errors.New("运行和状态目录必须允许服务写入")
		}
	default:
		if access == ServiceWrite {
			return windows.InvalidHandle, errors.New("仅运行和状态目录允许服务写入")
		}
	}
	if err := validateSystemAncestors(filepath.Dir(root)); err != nil {
		return windows.InvalidHandle, err
	}
	if rel != "." {
		if err := validateAppAncestors(root, filepath.Dir(path)); err != nil {
			return windows.InvalidHandle, err
		}
	}
	if create {
		if err := createDir(path, access); err != nil {
			return windows.InvalidHandle, err
		}
	}
	handle, err := openHandle(path, windows.READ_CONTROL|windows.FILE_READ_ATTRIBUTES|windows.FILE_TRAVERSE, true)
	if err != nil {
		return windows.InvalidHandle, err
	}
	if err := checkACL(handle, access, true); err != nil {
		windows.CloseHandle(handle)
		return windows.InvalidHandle, err
	}
	return handle, nil
}

func createDir(path string, access Access) error {
	name, err := filePath(path)
	if err != nil {
		return err
	}
	sa, err := protectedAttributes(access, true)
	if err != nil {
		return err
	}
	if err := windows.CreateDirectory(name, sa); err != nil && err != windows.ERROR_ALREADY_EXISTS {
		return err
	}
	return nil
}

func protectedAttributes(access Access, dir bool) (*windows.SecurityAttributes, error) {
	sd, err := descriptor(access, dir)
	if err != nil {
		return nil, err
	}
	owner, err := privilegedOwner()
	if err != nil {
		return nil, err
	}
	// 创建时直接指定所有者和受保护的 DACL，不在写入后修改权限。
	sd, err = sd.ToAbsolute()
	if err != nil {
		return nil, err
	}
	if err := sd.SetOwner(owner, false); err != nil {
		return nil, err
	}
	sa := &windows.SecurityAttributes{SecurityDescriptor: sd}
	sa.Length = uint32(unsafe.Sizeof(*sa))
	return sa, nil
}

func inspectDir(path string, inspect func(windows.Handle) error) error {
	handle, err := openHandle(path, windows.READ_CONTROL|windows.FILE_READ_ATTRIBUTES, true)
	if err != nil {
		return err
	}
	defer windows.CloseHandle(handle)
	return inspect(handle)
}

func validateAppAncestors(root, path string) error {
	if strings.EqualFold(root, path) {
		return inspectDir(root, func(handle windows.Handle) error { return checkACL(handle, ServiceRead, true) })
	}
	if err := validateAppAncestors(root, filepath.Dir(path)); err != nil {
		return err
	}
	return inspectDir(path, func(handle windows.Handle) error {
		if err := checkACL(handle, ServiceRead, true); err == nil {
			return nil
		}
		return checkACL(handle, Private, true)
	})
}

func validateSystemAncestors(programFiles string) error {
	// Program Files 及其上级在使用前逐层验证，避免跟随可能已存在的目录联接。
	var dirs []string
	for dir := programFiles; ; dir = filepath.Dir(dir) {
		dirs = append(dirs, dir)
		if filepath.Dir(dir) == dir {
			break
		}
	}
	for i := len(dirs) - 1; i >= 0; i-- {
		err := inspectDir(dirs[i], func(handle windows.Handle) error { return checkSystemDir(handle, i == 0) })
		if err != nil {
			return &os.PathError{Op: "检查系统上级目录", Path: dirs[i], Err: err}
		}
	}
	return nil
}

func checkSystemDir(handle windows.Handle, programFiles bool) error {
	_, owner, acl, err := aclInfo(handle)
	if err != nil {
		return err
	}
	if !trustedOwner(owner) && owner.String() != installerSID() {
		return errors.New("上级目录的所有者不可信")
	}
	// 驱动器根目录可允许普通用户创建同级目录，但不得允许删除、改权或替换祖先。
	forbidden := uint32(windows.GENERIC_ALL | windows.DELETE | windows.WRITE_DAC | windows.WRITE_OWNER | deleteChild)
	if programFiles {
		forbidden |= windows.GENERIC_WRITE | windows.FILE_WRITE_DATA | windows.FILE_APPEND_DATA | windows.FILE_WRITE_EA | windows.FILE_WRITE_ATTRIBUTES
	}
	for i := uint32(0); i < uint32(acl.AceCount); i++ {
		ace, err := checkedACE(acl, i)
		if err != nil {
			return err
		}
		if ace.Header.AceFlags&windows.INHERIT_ONLY_ACE != 0 || ace.Header.AceType == windows.ACCESS_DENIED_ACE_TYPE {
			continue
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
			return errors.New("上级目录存在无法验证的权限条目")
		}
		if uint32(ace.Mask)&forbidden != 0 {
			sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
			if !trustedOwner(sid) && sid.String() != installerSID() {
				return errors.New("上级目录允许不可信的修改")
			}
		}
	}
	return nil
}
