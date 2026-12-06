package main

import (
	"bytes"
	"cmp"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const (
	monitoringRetention = 7 * 24 * time.Hour
	// 30 分钟为一个文件，保留原有文件数上限；新文件与旧 Agent 的读取空间隔离。
	monitoringMaxBatches       = 512
	monitoringFileLimit        = 256 << 10
	monitoringStaging          = "staging.json"
	monitoringTelemetryStaging = "staging-v1.json"
	monitoringTelemetryMarker  = "recording-v1"
	monitoringSecondsStaging   = "staging-v2.json"
	monitoringSecondsSuffix    = ".v2.json"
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

func (s *monitoringSpool) recordingTelemetry(enabled bool) error {
	if err := s.checkDir(); err != nil {
		if !enabled && errors.Is(err, fs.ErrNotExist) {
			return nil
		}
		return err
	}
	active, err := readMonitoringMarker(s.path(monitoringTelemetryMarker))
	if err == nil && active == enabled || !enabled && errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return s.write(monitoringTelemetryMarker, enabled)
}

func (s *monitoringSpool) wasRecordingTelemetry() bool {
	if s.checkDir() != nil {
		return false
	}
	active, err := readMonitoringMarker(s.path(monitoringTelemetryMarker))
	return err == nil && active
}

func readMonitoringSamples(filename string) ([]client.MonitoringSample, error) {
	seconds := strings.HasSuffix(filename, monitoringSecondsSuffix) || strings.HasSuffix(filename, monitoringSecondsStaging)
	file, err := openMonitoringSamples(filename)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, monitoringFileLimit+1))
	if err != nil {
		return nil, err
	}
	if len(data) > monitoringFileLimit {
		return nil, fs.ErrInvalid
	}
	var samples []client.MonitoringSample
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if decoder.Decode(&samples) != nil || decoder.Decode(new(any)) != io.EOF || len(samples) == 0 || len(samples) > client.MonitoringBatchSize {
		return nil, fs.ErrInvalid
	}
	for i, sample := range samples {
		span := monitoringMinute.Milliseconds()
		if seconds {
			if !client.ValidMonitoringInterval(sample.SpanSeconds) {
				return nil, fs.ErrInvalid
			}
			span = int64(sample.SpanSeconds) * 1000
		} else if sample.SpanSeconds != 0 || sample.ProcessCount != nil || sample.ProcessResources != nil {
			return nil, fs.ErrInvalid
		}
		if sample.At <= 0 || sample.At%span != 0 || i > 0 && sample.At <= samples[i-1].At {
			return nil, fs.ErrInvalid
		}
		for _, value := range [...]*float64{sample.CPUPercent, sample.MemoryPercent, sample.RootDiskPercent} {
			if value != nil && (*value < 0 || *value > 100) {
				return nil, fs.ErrInvalid
			}
		}
	}
	return samples, nil
}

func (s *monitoringSpool) append(sample client.MonitoringSample) error {
	staging := monitoringStaging
	if sample.SpanSeconds != 0 {
		staging = monitoringSecondsStaging
	} else if sample.Telemetry != nil {
		staging = monitoringTelemetryStaging
	}
	samples, err := readMonitoringSamples(s.path(staging))
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	if len(samples) != 0 && samples[len(samples)-1].At >= sample.At {
		return nil // No duplicate minute if the host falls back or restarts in the same minute.
	}
	if len(samples) == client.MonitoringBatchSize {
		if _, err := s.seal(staging, samples); err != nil {
			return err
		}
		samples = nil
	}
	return s.write(staging, append(samples, sample))
}

func (s *monitoringSpool) seal(staging string, samples []client.MonitoringSample) (monitoringBatch, error) {
	batch := monitoringBatch{at: samples[0].At, id: newMonitoringID()}
	batch.name = fmt.Sprintf("%019d-%s.json", batch.at, batch.id)
	if staging == monitoringTelemetryStaging {
		batch.name = strings.TrimSuffix(batch.name, ".json") + ".v1.json"
	} else if staging == monitoringSecondsStaging {
		batch.name = strings.TrimSuffix(batch.name, ".json") + monitoringSecondsSuffix
	}
	err := replaceMonitoringFile(s.path(staging), s.path(batch.name))
	return batch, err
}

func parseMonitoringBatch(name string) (monitoringBatch, bool) {
	suffix := ".json"
	if strings.HasSuffix(name, ".v1.json") {
		suffix = ".v1.json"
	} else if strings.HasSuffix(name, monitoringSecondsSuffix) {
		suffix = monitoringSecondsSuffix
	}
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
		case name == monitoringStaging || name == monitoringTelemetryStaging || name == monitoringSecondsStaging:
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
	return s.pendingForPolicy(now, true)
}

func (s *monitoringSpool) pendingForPolicy(now time.Time, seconds bool) ([]monitoringBatch, error) {
	batches, err := s.monitoringFiles.prune(now.Add(-monitoringRetention).UnixMilli())
	if !seconds {
		batches = slices.DeleteFunc(batches, func(batch monitoringBatch) bool { return strings.HasSuffix(batch.name, monitoringSecondsSuffix) })
	}
	if err != nil || len(batches) > 0 {
		return batches, err
	}
	// Sealed records always precede staging. No UUID is exposed until the JSON is immutable.
	var staged []monitoringBatch
	for _, staging := range [...]string{monitoringStaging, monitoringTelemetryStaging, monitoringSecondsStaging} {
		if !seconds && staging == monitoringSecondsStaging {
			continue
		}
		samples, err := readMonitoringSamples(s.path(staging))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		batch, err := s.seal(staging, samples)
		if err != nil {
			return nil, err
		}
		staged = append(staged, batch)
	}
	slices.SortFunc(staged, func(a, b monitoringBatch) int { return cmp.Compare(a.at, b.at) })
	return staged, nil
}

func (s *monitoringSpool) send(batch monitoringBatch, send func(client.MonitoringReport) error) error {
	path := s.path(batch.name)
	samples, err := readMonitoringSamples(path)
	if err != nil {
		return err
	}
	report := client.MonitoringReport{ID: batch.id, Samples: samples}
	if strings.HasSuffix(batch.name, monitoringSecondsSuffix) {
		report.Format = client.MonitoringSecondsFormat
	}
	if err := send(report); err != nil {
		return err
	}
	return deleteMonitoringFile(s.dir, path)
}
