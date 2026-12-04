package update

import (
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"

	"github.com/mu-xiao-tan/t-one/agent/internal/winhost"
)

func (s *releaseStore) stage(ctx context.Context, l layout, version string, rel release) error {
	archive, err := os.CreateTemp(l.private, ".stage-*")
	if err != nil {
		return err
	}
	defer os.Remove(archive.Name())
	defer archive.Close()
	if err := s.download(ctx, archive, rel); err != nil {
		return err
	}
	if _, err := archive.Seek(0, io.SeekStart); err != nil {
		return err
	}
	dir := filepath.Join(l.versions, version)
	if err := winhost.EnsureDir(dir, winhost.ServiceRead); err != nil {
		return err
	}
	dst := filepath.Join(dir, executableName)
	if _, err := os.Lstat(dst); errors.Is(err, os.ErrNotExist) {
		return l.publish(dst, winhost.ServiceRead, true, func(w io.Writer) error {
			return extract(w, archive, executableName)
		})
	} else if err != nil {
		return err
	}

	// 之前下载的同版本文件只有逐字节一致时才可复用。
	candidate, err := os.CreateTemp(l.private, ".stage-*")
	if err != nil {
		return err
	}
	defer os.Remove(candidate.Name())
	err = extract(candidate, archive, executableName)
	if closeErr := candidate.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return sameWindowsExecutable(candidate.Name(), dst)
}
