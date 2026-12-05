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
	"io"
	"time"
)

const (
	maxBinaryBytes = 64 << 20
	maxTarPadding  = 1 << 20
	tarBlockSize   = 512
)

func (s *releaseStore) download(ctx context.Context, dst io.Writer, rel release) error {
	// 不沿用发布信息的两分钟时限，但仍受调用者和自身时限约束。
	ctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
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

func extract(dst io.Writer, src io.Reader, name string) error {
	invalid := errors.New("Agent archive must contain exactly one regular executable")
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
	if err != nil || header.Name != name || header.Format != tar.FormatUSTAR || header.Size < 1 || header.Size > maxBinaryBytes || header.Linkname != "" {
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
