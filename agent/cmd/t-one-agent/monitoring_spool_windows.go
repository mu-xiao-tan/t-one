package main

import (
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/winhost"
	"golang.org/x/sys/windows"
)

const (
	monitoringWindowsPrefix    = "monitoring-"
	monitoringWindowsKeyLength = 2 * len([32]byte{})
)

func openMonitoringSpool(state string, key [32]byte, create bool) (*monitoringSpool, error) {
	// LocalService can write inside state but cannot provision new protected directories.
	// Use identity-prefixed files in the existing winhost ServiceWrite directory.
	file, err := winhost.OpenOwnedRuntimeLock(filepath.Join(state, monitoringWindowsPrefix+"lock"), create)
	if err != nil {
		return nil, err
	}
	if err := lockMonitoringFile(file); err != nil {
		file.Close()
		return nil, err
	}
	files := monitoringFiles{dir: state, prefix: monitoringWindowsPrefix + hex.EncodeToString(key[:]) + "-"}
	return &monitoringSpool{root: state, monitoringFiles: files, lock: file}, nil
}

func lockMonitoringFile(file *os.File) error {
	var offset windows.Overlapped
	if err := windows.LockFileEx(windows.Handle(file.Fd()), windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0, &offset); err != nil {
		return &os.PathError{Op: "锁定主机监测缓冲区", Path: file.Name(), Err: err}
	}
	return nil
}

func (s *monitoringSpool) checkDir() error { return winhost.ValidateDir(s.dir, winhost.ServiceWrite) }

func (s *monitoringSpool) prepare() error { return s.checkDir() }

func readMonitoringMarker(path string) (bool, error) {
	return readJSONWith[bool](path, winhost.OpenOwnedRuntimeRead)
}

func (s *monitoringSpool) stopRecording(marker string) error {
	active, err := readMonitoringMarker(marker)
	if errors.Is(err, fs.ErrNotExist) || err == nil && !active {
		return nil
	}
	// Unlike unlink, a write-through replacement durably clears the capability.
	return s.write("recording", false)
}

// Windows Server 2008 R2 has no directory fsync. Each file is flushed before
// the write-through rename; replaying an acknowledged deletion is harmless.
func syncMonitoringDir(string) error { return nil }

func openMonitoringSamples(filename string) (*os.File, error) {
	file, err := winhost.OpenOwnedRuntimeRead(filename)
	if err != nil {
		return nil, err
	}
	info, err := file.Stat()
	if err == nil && info.Size() > monitoringFileLimit {
		err = fs.ErrInvalid
	}
	if err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func createMonitoringTemp(f monitoringFiles) (*os.File, error) {
	return winhost.CreateOwnedRuntimeTemp(f.dir, f.prefix+".agent-")
}

func checkMonitoringFile(path string) error {
	file, err := winhost.OpenOwnedRuntimeRead(path)
	if err != nil {
		return err
	}
	return file.Close()
}

func replaceMonitoringFile(from, to string) error {
	if err := checkMonitoringFile(from); err != nil {
		return err
	}
	if err := checkMonitoringFile(to); err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return winhost.ReplaceFile(from, to)
}

func removeMonitoringFile(path string) error {
	if err := checkMonitoringFile(path); err != nil {
		return err
	}
	name, err := windows.UTF16PtrFromString(path)
	if err == nil {
		err = windows.DeleteFile(name)
	}
	if err != nil {
		return &os.PathError{Op: "删除主机监测缓冲文件", Path: path, Err: err}
	}
	return nil
}

func (s *monitoringSpool) prune(now time.Time) error {
	if err := s.checkDir(); err != nil {
		return err
	}
	cutoff := now.Add(-monitoringRetention).UnixMilli()
	entries, err := os.ReadDir(s.root)
	if err != nil {
		return err
	}
	// ReadDir sorts names, so each identity is contiguous and batches stay in
	// chronological order. Prune each identity only once, without a second scan.
	for len(entries) > 0 {
		name := entries[0].Name()
		const n = len(monitoringWindowsPrefix) + monitoringWindowsKeyLength + 1
		if len(name) <= n || !strings.HasPrefix(name, monitoringWindowsPrefix) || name[n-1] != '-' {
			entries = entries[1:]
			continue
		}
		prefix := name[:n]
		if strings.ContainsFunc(prefix[len(monitoringWindowsPrefix):n-1], func(c rune) bool {
			return !(c >= '0' && c <= '9' || c >= 'a' && c <= 'f')
		}) {
			entries = entries[1:]
			continue
		}
		end := 1
		for end < len(entries) && strings.HasPrefix(entries[end].Name(), prefix) {
			end++
		}
		files := monitoringFiles{dir: s.root, prefix: prefix}
		batches, err := files.pruneEntries(entries[:end], cutoff)
		if err != nil {
			return err
		}
		if prefix != s.prefix && len(batches) == 0 {
			legacyErr := checkMonitoringFile(files.path(monitoringStaging))
			telemetryErr := checkMonitoringFile(files.path(monitoringTelemetryStaging))
			if errors.Is(legacyErr, fs.ErrNotExist) && errors.Is(telemetryErr, fs.ErrNotExist) {
				for _, marker := range [...]string{"recording", monitoringTelemetryMarker} {
					if err := deleteMonitoringFile(files.dir, files.path(marker)); err != nil {
						return err
					}
				}
			} else {
				for _, err := range [...]error{legacyErr, telemetryErr} {
					if err != nil && !errors.Is(err, fs.ErrNotExist) {
						return err
					}
				}
			}
		}
		entries = entries[end:]
	}
	return nil
}
