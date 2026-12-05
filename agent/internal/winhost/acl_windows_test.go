package winhost

import (
	"io"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestServiceSID(t *testing.T) {
	// Windows Modules Installer 的已知 SID 同时校验字母大小写、UTF-16LE 和 DWORD 顺序。
	const want = "S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464"
	for _, name := range []string{"TrustedInstaller", "trustedinstaller", "TRUSTEDINSTALLER"} {
		if got := serviceSID(name); got != want {
			t.Errorf("serviceSID(%q) = %s, want %s", name, got, want)
		}
	}
}

func TestDirectorySecurityDescriptor(t *testing.T) {
	for _, tc := range []struct {
		name   string
		access Access
		mask   uint32
	}{
		{"private", Private, 0},
		{"service-read", ServiceRead, windows.FILE_GENERIC_READ | windows.FILE_GENERIC_EXECUTE},
		{"service-write", ServiceWrite, windows.FILE_GENERIC_READ | windows.FILE_GENERIC_WRITE | windows.FILE_TRAVERSE | deleteChild},
	} {
		t.Run(tc.name, func(t *testing.T) {
			sd, err := descriptor(tc.access, true)
			if err != nil {
				t.Fatal(err)
			}
			control, _, err := sd.Control()
			if err != nil {
				t.Fatal(err)
			}
			if control&windows.SE_DACL_PROTECTED == 0 {
				t.Fatal("目录 DACL 未阻止继承")
			}
			acl, _, err := sd.DACL()
			if err != nil {
				t.Fatal(err)
			}
			if acl == nil {
				t.Fatal("缺少 DACL")
			}
			wantCount := uint16(2)
			if tc.mask != 0 {
				wantCount++
			}
			if acl.AceCount != wantCount {
				t.Fatalf("ACE 数量 = %d, 预期 %d", acl.AceCount, wantCount)
			}
			if tc.mask != 0 {
				ace, err := checkedACE(acl, 2)
				if err != nil {
					t.Fatal(err)
				}
				if uint32(ace.Mask) != tc.mask || ace.Header.AceFlags != inherit || ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE {
					t.Fatalf("服务 ACE: mask=%#x flags=%#x type=%d", ace.Mask, ace.Header.AceFlags, ace.Header.AceType)
				}
			}
		})
	}
}

func TestProtectedFileCanBePublishedWithItsFinalPermissions(t *testing.T) {
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token); err != nil {
		t.Fatal(err)
	}
	defer token.Close()
	if !token.IsElevated() {
		t.Skip("需要提升的 Windows 管理员会话")
	}
	base := t.TempDir()
	dir := filepath.Join(base, "settings")
	if err := createDir(dir, ServiceRead); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(dir, "identity.json")
	for _, value := range []string{"first identity", "replacement identity"} {
		f, err := CreateProtectedTemp(dir, ".agent-", ServiceRead)
		if err != nil {
			t.Fatal(err)
		}
		defer f.Close()
		if err := ValidateFile(f.Name(), ServiceRead); err != nil {
			t.Fatalf("写入之前必须已有最终访问策略：%v", err)
		}
		if _, err := io.WriteString(f, value); err != nil {
			t.Fatal(err)
		}
		if err := f.Sync(); err != nil {
			t.Fatal(err)
		}
		if err := f.Close(); err != nil {
			t.Fatal(err)
		}
		if err := ReplaceFile(f.Name(), dst); err != nil {
			t.Fatal(err)
		}
	}
	f, err := OpenProtectedRead(dst, ServiceRead)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	value, err := io.ReadAll(f)
	if err != nil || string(value) != "replacement identity" {
		t.Fatalf("未读到更新后的设备身份：%q, %v", value, err)
	}
}

// 不启动或替换已安装的服务；整个写入及发布流程只使用测试目录。
func TestOwnedRuntimeTempCanBePublished(t *testing.T) {
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token); err != nil {
		t.Fatal(err)
	}
	defer token.Close()
	if !token.IsElevated() {
		t.Skip("需要提升的 Windows 管理员会话")
	}
	dir := filepath.Join(t.TempDir(), "state")
	if err := createDir(dir, ServiceWrite); err != nil {
		t.Fatal(err)
	}
	handle, err := openHandle(dir, windows.READ_CONTROL|windows.FILE_READ_ATTRIBUTES|windows.FILE_TRAVERSE, true)
	if err != nil {
		t.Fatal(err)
	}
	defer windows.CloseHandle(handle)
	security, err := runtimeFileSecurity()
	if err != nil {
		t.Fatal(err)
	}
	const name = ".agent-test"
	f, err := openRuntimeFileIn(handle, filepath.Join(dir, name), name, windows.FILE_GENERIC_WRITE, shareAll, windows.FILE_CREATE, security, true)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	if _, err := io.WriteString(f, "true\n"); err != nil {
		t.Fatal(err)
	}
	if err := f.Sync(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	const published = "recording"
	path := filepath.Join(dir, published)
	if err := ReplaceFile(f.Name(), path); err != nil {
		t.Fatal(err)
	}
	marker, err := openRuntimeFileIn(handle, path, published, windows.FILE_GENERIC_READ, shareAll, windows.FILE_OPEN, nil, true)
	if err != nil {
		t.Fatal(err)
	}
	defer marker.Close()
	got, err := io.ReadAll(marker)
	if err != nil || string(got) != "true\n" {
		t.Fatalf("未读到已发布的录制标记：%q, %v", got, err)
	}
}
