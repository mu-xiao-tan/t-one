package main

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/sys/windows"
)

func TestMonitoringLockAllowsOneOwnerUntilClose(t *testing.T) {
	path := filepath.Join(t.TempDir(), "monitoring-lock")
	open := func() *os.File {
		t.Helper()
		name, err := windows.UTF16PtrFromString(path)
		if err != nil {
			t.Fatal(err)
		}
		handle, err := windows.CreateFile(name, windows.GENERIC_READ|windows.GENERIC_WRITE,
			windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE, nil, windows.OPEN_ALWAYS, 0, 0)
		if err != nil {
			t.Fatal(err)
		}
		file := os.NewFile(uintptr(handle), path)
		t.Cleanup(func() { file.Close() })
		return file
	}
	first, second := open(), open()
	if err := lockMonitoringFile(first); err != nil {
		t.Fatal(err)
	}
	if err := lockMonitoringFile(second); !errors.Is(err, windows.ERROR_LOCK_VIOLATION) {
		t.Fatalf("second writer error = %v, want lock violation", err)
	}
	if err := first.Close(); err != nil {
		t.Fatal(err)
	}
	if err := lockMonitoringFile(second); err != nil {
		t.Fatal("lock did not release when its owner closed it:", err)
	}
}
