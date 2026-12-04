package update

import (
	"bytes"
	"context"
	"crypto/sha256"
	"errors"
	"hash"
	"io"
	"os"
	"path/filepath"
)

const (
	executableName = "t-one-agent"
)

func (s *releaseStore) stage(ctx context.Context, l layout, version string, rel release) error {
	stage, err := os.MkdirTemp(l.root, ".update-stage-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	archive, err := os.OpenFile(filepath.Join(stage, "archive"), os.O_CREATE|os.O_EXCL|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	defer archive.Close()
	if err := s.download(ctx, archive, rel); err != nil {
		return err
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		return err
	}
	candidate := filepath.Join(stage, "version")
	if err := os.Mkdir(candidate, 0700); err != nil {
		return err
	}
	file, err := os.OpenFile(filepath.Join(candidate, executableName), os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0700)
	if err != nil {
		return err
	}
	destination := filepath.Join(l.versions, version)
	_, statErr := os.Lstat(destination)
	if statErr != nil && !errors.Is(statErr, os.ErrNotExist) {
		file.Close()
		return statErr
	}
	var writer io.Writer = file
	var digest hash.Hash
	if statErr == nil {
		digest = sha256.New()
		writer = io.MultiWriter(file, digest)
	}
	err = extract(writer, archive, executableName)
	if err == nil {
		err = file.Chmod(0755)
	}
	if err == nil {
		err = file.Sync()
	}
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	if err := os.Chmod(candidate, 0755); err != nil {
		return err
	}
	if err := syncDirectory(candidate); err != nil {
		return err
	}
	if statErr == nil {
		// A previously staged but never activated version may survive a crash.
		// Never replace an immutable version with different bytes.
		if err := l.validateVersion(version); err != nil {
			return err
		}
		existing, err := os.Open(filepath.Join(destination, executableName))
		if err != nil {
			return err
		}
		defer existing.Close()
		h := sha256.New()
		n, err := io.Copy(h, io.LimitReader(existing, maxBinaryBytes+1))
		if err != nil || n > maxBinaryBytes || !bytes.Equal(digest.Sum(nil), h.Sum(nil)) {
			return errors.New("staged Agent version disagrees with the verified release")
		}
	} else if err := os.Rename(candidate, destination); err != nil {
		return err
	}
	return syncDirectory(l.versions)
}
