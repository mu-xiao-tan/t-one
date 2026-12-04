package main

import (
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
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
	root string
	monitoringFiles
	lock *os.File
}

type monitoringFiles struct {
	dir, prefix string
}

func (f monitoringFiles) path(name string) string {
	return filepath.Join(f.dir, f.prefix+name)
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

// The marker permits resource-only collection after restarting offline, never probes or POSTs.
func (s *monitoringSpool) recording(enabled bool) error {
	marker := s.path("recording")
	if !enabled {
		if err := s.checkDir(); err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		return s.stopRecording(marker)
	}
	if err := s.prepare(); err != nil {
		return err
	}
	if active, err := readMonitoringMarker(marker); err == nil && active {
		return nil
	}
	if err := syncMonitoringDir(s.root); err != nil {
		return err
	}
	return s.write("recording", true)
}

func (s *monitoringSpool) wasRecording() bool {
	if s.checkDir() != nil {
		return false
	}
	active, err := readMonitoringMarker(s.path("recording"))
	return err == nil && active
}

func readMonitoringSamples(filename string) ([]client.MonitoringSample, error) {
	samples, err := readJSONWith[[]client.MonitoringSample](filename, openMonitoringSamples)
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
	samples, err := readMonitoringSamples(s.path(monitoringStaging))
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
	return s.write(monitoringStaging, append(samples, sample))
}

func (s *monitoringSpool) seal(samples []client.MonitoringSample) (monitoringBatch, error) {
	batch := monitoringBatch{at: samples[0].At, id: newMonitoringID()}
	batch.name = fmt.Sprintf("%019d-%s.json", batch.at, batch.id)
	err := replaceMonitoringFile(s.path(monitoringStaging), s.path(batch.name))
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

func (f monitoringFiles) write(name string, value any) error {
	file, err := createMonitoringTemp(f)
	if err != nil {
		return err
	}
	defer removeMonitoringFile(file.Name())
	defer file.Close()
	if err := json.NewEncoder(file).Encode(value); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return replaceMonitoringFile(file.Name(), f.path(name))
}

func deleteMonitoringFile(dir, path string) error {
	if err := removeMonitoringFile(path); err != nil {
		if errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	return syncMonitoringDir(dir)
}

func (f monitoringFiles) prune(cutoff int64) ([]monitoringBatch, error) {
	entries, err := os.ReadDir(f.dir) // Timestamp-prefixed sealed names sort oldest-first.
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return f.pruneEntries(entries, cutoff)
}

func (f monitoringFiles) pruneEntries(entries []os.DirEntry, cutoff int64) ([]monitoringBatch, error) {
	var batches []monitoringBatch
	var changed bool
	remove := func(name string) error {
		if err := removeMonitoringFile(f.path(name)); err != nil {
			return err
		}
		changed = true
		return nil
	}
	for _, entry := range entries {
		name, ok := strings.CutPrefix(entry.Name(), f.prefix)
		if !ok {
			continue
		}
		switch {
		case strings.HasPrefix(name, ".agent-"):
			// Orphaned atomic temp files can remain after abrupt shutdown; no report uses one.
			if err := remove(name); err != nil {
				return nil, err
			}
		case name == monitoringStaging:
			samples, err := readMonitoringSamples(f.path(name))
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
				if err := f.write(name, samples[first:]); err != nil {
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
		if err := syncMonitoringDir(f.dir); err != nil {
			return nil, err
		}
	}
	return batches, nil
}

func (s *monitoringSpool) pending(now time.Time) ([]monitoringBatch, error) {
	batches, err := s.monitoringFiles.prune(now.Add(-monitoringRetention).UnixMilli())
	if err != nil || len(batches) > 0 {
		return batches, err
	}
	// Sealed records always precede staging. No UUID is exposed until the JSON is immutable.
	samples, err := readMonitoringSamples(s.path(monitoringStaging))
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
	path := s.path(batch.name)
	samples, err := readMonitoringSamples(path)
	if err != nil {
		return err
	}
	if err := send(client.MonitoringReport{ID: batch.id, Samples: samples}); err != nil {
		return err
	}
	return deleteMonitoringFile(s.dir, path)
}
