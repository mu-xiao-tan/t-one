package winhost

import (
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
