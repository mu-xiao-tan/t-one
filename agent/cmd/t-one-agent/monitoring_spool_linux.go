package main

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const (
	monitoringRetention = 7 * 24 * time.Hour
	// Each sealed/staging file is bounded to 8 KiB. With normally full offline
	// batches the cap fits one week of minute samples; repeated intermittent
	// failures can seal smaller batches and hit the count cap earlier.
	monitoringMaxBatches = 512
	monitoringFileLimit  = 8 << 10
	monitoringStaging    = "staging.json"
)

type monitoringSpool struct {
	root, dir string
	lock      *os.File
}

type monitoringBatch struct {
	name string
	at   int64
	id   string
}

func newMonitoringID() string {
	var id [16]byte
	_, _ = rand.Read(id[:]) // crypto/rand.Read fills the buffer or terminates the process.
	id[6] = id[6]&0x0f | 0x40
	id[8] = id[8]&0x3f | 0x80
	var text [36]byte
	hex.Encode(text[0:8], id[0:4])
	hex.Encode(text[9:13], id[4:6])
	hex.Encode(text[14:18], id[6:8])
	hex.Encode(text[19:23], id[8:10])
	hex.Encode(text[24:], id[10:])
	text[8], text[13], text[18], text[23] = '-', '-', '-', '-'
	return string(text[:])
}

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
	if info, err := os.Lstat(root); err != nil {
		return nil, err
	} else if !info.IsDir() || info.Mode().Perm() != 0700 {
		return nil, fs.ErrPermission
	}
	lock, err := os.OpenFile(filepath.Join(root, "lock"), os.O_CREATE|os.O_RDWR|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(lock.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		lock.Close()
		return nil, err
	}
	dir := filepath.Join(root, hex.EncodeToString(key[:]))
	return &monitoringSpool{root: root, dir: dir, lock: lock}, nil
}

func (s *monitoringSpool) privateDir() error {
	info, err := os.Lstat(s.dir)
	if err != nil {
		return err
	}
	if !info.IsDir() || info.Mode().Perm() != 0700 {
		return fs.ErrPermission
	}
	return nil
}

// The Linux service's private state directory is used only after negotiation. The
// marker permits resource-only collection after restarting offline, never probes or POSTs.
func (s *monitoringSpool) recording(enabled bool) error {
	marker := filepath.Join(s.dir, "recording")
	if !enabled {
		if err := s.privateDir(); err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		return deleteMonitoringFile(s.dir, marker)
	}
	if err := os.Mkdir(s.dir, 0700); err != nil && !errors.Is(err, fs.ErrExist) {
		return err
	}
	if err := s.privateDir(); err != nil {
		return err
	}
	if active, err := readJSON[bool](marker); err == nil && active {
		return nil
	}
	if err := syncMonitoringDir(s.root); err != nil {
		return err
	}
	return writeJSON(marker, true, -1, 0600)
}

func (s *monitoringSpool) wasRecording() bool {
	if s.privateDir() != nil {
		return false
	}
	active, err := readJSON[bool](filepath.Join(s.dir, "recording"))
	return err == nil && active
}

func readMonitoringSamples(filename string) ([]client.MonitoringSample, error) {
	info, err := os.Lstat(filename)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() || info.Size() > monitoringFileLimit {
		return nil, fs.ErrInvalid
	}
	samples, err := readJSON[[]client.MonitoringSample](filename)
	if err == nil && (len(samples) == 0 || len(samples) > client.MonitoringBatchSize) {
		return nil, fs.ErrInvalid
	}
	for i, sample := range samples {
		if sample.At <= 0 || sample.At%monitoringMinute.Milliseconds() != 0 || i > 0 && sample.At <= samples[i-1].At {
			return nil, fs.ErrInvalid
		}
		for _, value := range [...]*float64{sample.CPUPercent, sample.MemoryPercent, sample.RootDiskPercent} {
			if value != nil && (*value < 0 || *value > 100) {
				return nil, fs.ErrInvalid
			}
		}
	}
	return samples, err
}

func (s *monitoringSpool) append(sample client.MonitoringSample) error {
	filename := filepath.Join(s.dir, monitoringStaging)
	samples, err := readMonitoringSamples(filename)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if len(samples) != 0 && samples[len(samples)-1].At >= sample.At {
		return nil // No duplicate minute if the host falls back or restarts in the same minute.
	}
	if len(samples) == client.MonitoringBatchSize {
		if _, err := s.seal(samples); err != nil {
			return err
		}
		samples = nil
	}
	return writeJSON(filename, append(samples, sample), -1, 0600)
}

func (s *monitoringSpool) seal(samples []client.MonitoringSample) (monitoringBatch, error) {
	batch := monitoringBatch{at: samples[0].At, id: newMonitoringID()}
	batch.name = fmt.Sprintf("%019d-%s.json", batch.at, batch.id)
	err := replaceJSON(filepath.Join(s.dir, monitoringStaging), filepath.Join(s.dir, batch.name), -1)
	return batch, err
}

func parseMonitoringBatch(name string) (monitoringBatch, bool) {
	const suffix = ".json"
	if len(name) != 19+1+36+len(suffix) || name[19] != '-' || !strings.HasSuffix(name, suffix) {
		return monitoringBatch{}, false
	}
	at, err := strconv.ParseInt(name[:19], 10, 64)
	if err != nil || at <= 0 {
		return monitoringBatch{}, false
	}
	return monitoringBatch{name: name, at: at, id: name[20 : 20+36]}, true
}

func deleteMonitoringFile(dir, path string) error {
	if err := os.Remove(path); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	return syncMonitoringDir(dir)
}

func pruneMonitoringDir(dir string, cutoff int64) ([]monitoringBatch, error) {
	entries, err := os.ReadDir(dir) // Timestamp-prefixed sealed names sort oldest-first.
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var batches []monitoringBatch
	var changed bool
	remove := func(name string) error {
		if err := os.Remove(filepath.Join(dir, name)); err != nil {
			return err
		}
		changed = true
		return nil
	}
	for _, entry := range entries {
		name := entry.Name()
		switch {
		case strings.HasPrefix(name, ".agent-"):
			// Orphaned atomic temp files can remain after abrupt shutdown; no report uses one.
			if err := remove(name); err != nil {
				return nil, err
			}
		case name == monitoringStaging:
			samples, err := readMonitoringSamples(filepath.Join(dir, name))
			if err != nil {
				return nil, err
			}
			first := 0
			for first < len(samples) && samples[first].At < cutoff {
				first++
			}
			if first == len(samples) {
				if err := remove(name); err != nil {
					return nil, err
				}
			} else if first > 0 {
				if err := writeJSON(filepath.Join(dir, name), samples[first:], -1, 0600); err != nil {
					return nil, err
				}
			}
		default:
			if batch, ok := parseMonitoringBatch(name); ok {
				if batch.at >= cutoff {
					batches = append(batches, batch)
				} else if err := remove(name); err != nil {
					return nil, err
				}
			}
		}
	}
	if extra := len(batches) - monitoringMaxBatches; extra > 0 {
		for _, batch := range batches[:extra] {
			if err := remove(batch.name); err != nil {
				return nil, err
			}
		}
		batches = batches[extra:]
	}
	if changed {
		if err := syncMonitoringDir(dir); err != nil {
			return nil, err
		}
	}
	return batches, nil
}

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
		dir := filepath.Join(s.root, identity.Name())
		batches, err := pruneMonitoringDir(dir, cutoff)
		if err != nil {
			return err
		}
		if dir != s.dir && len(batches) == 0 {
			if _, err := os.Stat(filepath.Join(dir, monitoringStaging)); errors.Is(err, fs.ErrNotExist) {
				if err := deleteMonitoringFile(dir, filepath.Join(dir, "recording")); err != nil {
					return err
				}
				if err := deleteMonitoringFile(s.root, dir); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func (s *monitoringSpool) pending(now time.Time) ([]monitoringBatch, error) {
	batches, err := pruneMonitoringDir(s.dir, now.Add(-monitoringRetention).UnixMilli())
	if err != nil || len(batches) > 0 {
		return batches, err
	}
	// Sealed records always precede staging. No UUID is exposed until the JSON is immutable.
	samples, err := readMonitoringSamples(filepath.Join(s.dir, monitoringStaging))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	batch, err := s.seal(samples)
	if err != nil {
		return nil, err
	}
	return []monitoringBatch{batch}, nil
}

func (s *monitoringSpool) send(batch monitoringBatch, send func(client.MonitoringReport) error) error {
	path := filepath.Join(s.dir, batch.name)
	samples, err := readMonitoringSamples(path)
	if err != nil {
		return err
	}
	if err := send(client.MonitoringReport{ID: batch.id, Samples: samples}); err != nil {
		return err
	}
	return deleteMonitoringFile(s.dir, path)
}
