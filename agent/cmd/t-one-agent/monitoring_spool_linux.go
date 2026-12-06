package main

import (
	"encoding/hex"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"syscall"
	"time"
)

func syncMonitoringDir(path string) error {
	dir, err := os.Open(path)
	if err != nil {
		return err
	}
	defer dir.Close()
	return dir.Sync()
}

func openMonitoringSpool(state string, key [32]byte, create bool) (*monitoringSpool, error) {
	root := filepath.Join(state, "monitoring")
	if create {
		if err := os.Mkdir(root, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
			return nil, err
		}
		if err := syncMonitoringDir(state); err != nil {
			return nil, err
		}
	} else if _, err := os.Lstat(root); err != nil {
		return nil, err
	}
	if err := checkMonitoringDir(root); err != nil {
		return nil, err
	}
	lock, err := os.OpenFile(filepath.Join(root, "lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, err
	}
	files := monitoringFiles{dir: filepath.Join(root, hex.EncodeToString(key[:]))}
	return &monitoringSpool{root: root, monitoringFiles: files, lock: lock}, nil
}

func checkMonitoringDir(path string) error {
	info, err := os.Lstat(path)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode().Perm() != 0700 {
		return fs.ErrPermission
	}
	return nil
}

func readMonitoringMarker(path string) (bool, error) { return readJSON[bool](path) }

func (s *monitoringSpool) stopRecording(marker string) error {
	return deleteMonitoringFile(s.dir, marker)
}

func (s *monitoringSpool) checkDir() error { return checkMonitoringDir(s.dir) }

func (s *monitoringSpool) prepare() error {
	if err := os.Mkdir(s.dir, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	return s.checkDir()
}

func openMonitoringSamples(filename string) (*os.File, error) {
	info, err := os.Lstat(filename)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > monitoringFileLimit {
		return nil, fs.ErrInvalid
	}
	return openJSON(filename)
}

func createMonitoringTemp(f monitoringFiles) (*os.File, error) {
	return createJSONTemp(f.dir, -1, 0600)
}

func replaceMonitoringFile(from, to string) error { return replaceJSON(from, to, -1) }

func removeMonitoringFile(path string) error { return os.Remove(path) }

func (s *monitoringSpool) prune(now time.Time) error {
	cutoff := now.Add(-monitoringRetention).UnixMilli()
	identities, err := os.ReadDir(s.root)
	if err != nil {
		return err
	}
	for _, identity := range identities {
		if !identity.IsDir() || len(identity.Name()) != 64 {
			continue
		}
		files := monitoringFiles{dir: filepath.Join(s.root, identity.Name())}
		batches, err := files.prune(cutoff)
		if err != nil {
			return err
		}
		if files.dir != s.dir && len(batches) == 0 {
			_, legacyErr := os.Stat(files.path(monitoringStaging))
			_, telemetryErr := os.Stat(files.path(monitoringTelemetryStaging))
			if errors.Is(legacyErr, fs.ErrNotExist) && errors.Is(telemetryErr, fs.ErrNotExist) {
				for _, marker := range [...]string{"recording", monitoringTelemetryMarker} {
					if err := deleteMonitoringFile(files.dir, files.path(marker)); err != nil {
						return err
					}
				}
				if err := deleteMonitoringFile(s.root, files.dir); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
