package update

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"hash"
	"io"
	"os"
	"path/filepath"
)

const (
	executableName = "t-one-agent"
	maxBinaryBytes = 64 << 20
	maxTarPadding  = 1 << 20
	tarBlockSize   = 512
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
	err = extract(writer, archive)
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

func (s *releaseStore) download(ctx context.Context, dst io.Writer, rel release) error {
	res, err := s.get(ctx, rel.archive, "application/octet-stream")
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.ContentLength >= 0 && res.ContentLength != rel.size {
		return errors.New("Agent archive content length disagrees with signed size")
	}
	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(dst, h), io.LimitReader(res.Body, rel.size+1))
	if err != nil {
		return fmt.Errorf("could not complete Agent archive download: %w", err)
	}
	if n != rel.size || !bytes.Equal(h.Sum(nil), rel.digest[:]) {
		return errors.New("Agent archive size or digest disagrees with signed manifest")
	}
	return nil
}

func extract(dst io.Writer, src io.Reader) error {
	invalid := errors.New("Agent archive must contain exactly one regular t-one-agent file")
	compressed := bufio.NewReader(src)
	gz, err := gzip.NewReader(compressed)
	if err != nil {
		return invalid
	}
	defer gz.Close()
	gz.Multistream(false)

	// Validate the physical header before tar.Reader can hide a PAX/GNU
	// extension, and accept only the canonical one-file USTAR layout.
	var block [tarBlockSize]byte
	if _, err := io.ReadFull(gz, block[:]); err != nil || (block[156] != tar.TypeReg && block[156] != tar.TypeRegA) {
		return invalid
	}
	header, err := tar.NewReader(bytes.NewReader(block[:])).Next()
	if err != nil || header.Name != executableName || header.Format != tar.FormatUSTAR || header.Size < 1 || header.Size > maxBinaryBytes || header.Linkname != "" {
		return invalid
	}
	if _, err := io.CopyN(dst, gz, header.Size); err != nil {
		return fmt.Errorf("could not extract Agent executable: %w", err)
	}
	padding := (tarBlockSize - int(header.Size%tarBlockSize)) % tarBlockSize
	if _, err := io.ReadFull(gz, block[:padding]); err != nil || !allZero(block[:padding]) {
		return invalid
	}
	// Exactly two end-of-archive blocks are required, followed only by zero
	// record padding (bounded even when the signed gzip is a compression bomb).
	for total := 0; ; total += tarBlockSize {
		n, err := io.ReadFull(gz, block[:])
		if err == io.EOF && n == 0 && total >= 2*tarBlockSize {
			break
		}
		if err != nil || total >= maxTarPadding || !allZero(block[:]) {
			return invalid
		}
	}
	if _, err := compressed.Peek(1); err != io.EOF {
		return invalid
	}
	return nil
}

func allZero(data []byte) bool {
	for _, b := range data {
		if b != 0 {
			return false
		}
	}
	return true
}
