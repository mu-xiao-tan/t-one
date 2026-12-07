package main

import (
	"crypto/sha256"
	"encoding/hex"
	"math"
	"strings"
	"time"
	"unicode"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const maxTelemetryInteger = uint64(1<<53 - 1)

// 同时限制线上的维度数量和 UTF-8 名称长度；标识不依赖显示名截断。
func telemetryDimension(key, label string) client.HostDimension {
	name := strings.TrimSpace(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == '\u2028' || r == '\u2029' || r == '<' || r == '>' || r == '&' {
			return '�'
		}
		return r
	}, label))
	for i := range name {
		if i > 92 {
			name = name[:i]
			break
		}
	}
	if name == "" {
		name = "?"
	}
	hash := sha256.Sum256([]byte(key))
	return client.HostDimension{ID: hex.EncodeToString(hash[:8]), Name: name}
}

type telemetryCounters struct {
	first, second     uint64
	firstOK, secondOK bool
}

func counterRate(previous, current uint64, previousOK, currentOK bool, seconds, cadence float64) *float64 {
	if !previousOK || !currentOK || current < previous || seconds < cadence/2 || seconds > cadence*1.5 {
		return nil
	}
	return new(float64(current-previous) / seconds)
}

func telemetryInteger(value uint64, ok bool) *uint64 {
	if !ok || value > maxTelemetryInteger {
		return nil
	}
	return new(value)
}

type interfaceReading struct {
	client.HostDimension
	telemetryCounters
	rxLink, txLink uint64
}

type diskReading struct {
	client.HostDimension
	telemetryCounters
}

type counterBaseline struct {
	id       string
	counters telemetryCounters
}

type hostTelemetrySampler struct {
	previousAt        time.Time
	interfaces, disks []counterBaseline
	cadence           time.Duration
}

func previousCounters(rows []counterBaseline, id string) telemetryCounters {
	for _, row := range rows {
		if row.id == id {
			return row.counters
		}
	}
	return telemetryCounters{}
}

func (s *hostTelemetrySampler) sample(now time.Time) *client.HostTelemetry {
	return s.update(now, hostLoad(), hostVolumes(), hostInterfaces(), hostDiskCounters())
}

func (s *hostTelemetrySampler) update(now time.Time, load *client.HostLoad, volumes []client.HostVolume, interfaces []interfaceReading, disks []diskReading) *client.HostTelemetry {
	seconds := now.Sub(s.previousAt).Seconds()
	cadence := s.cadence.Seconds()
	if cadence == 0 {
		cadence = 60
	}
	telemetry := &client.HostTelemetry{
		Load: load, Volumes: volumes,
		Interfaces: make([]client.HostInterface, len(interfaces)), DiskIO: make([]client.HostDiskIO, len(disks)),
	}
	if volumes == nil {
		telemetry.Volumes = []client.HostVolume{}
	}
	// 先读每个维度的前值，再复用前值存储；缺测时不跨区间补算。
	for i, row := range interfaces {
		previous, current := previousCounters(s.interfaces, row.ID), row.telemetryCounters
		telemetry.Interfaces[i] = client.HostInterface{
			HostDimension: row.HostDimension,
			RXBytes:       telemetryInteger(current.first, current.firstOK), TXBytes: telemetryInteger(current.second, current.secondOK),
			RXBytesPerSecond: counterRate(previous.first, current.first, previous.firstOK, current.firstOK, seconds, cadence),
			TXBytesPerSecond: counterRate(previous.second, current.second, previous.secondOK, current.secondOK, seconds, cadence),
			RXLinkBits:       telemetryInteger(row.rxLink, row.rxLink != 0), TXLinkBits: telemetryInteger(row.txLink, row.txLink != 0),
		}
	}
	for i, row := range disks {
		previous, current := previousCounters(s.disks, row.ID), row.telemetryCounters
		telemetry.DiskIO[i] = client.HostDiskIO{
			HostDimension:       row.HostDimension,
			ReadBytesPerSecond:  counterRate(previous.first, current.first, previous.firstOK, current.firstOK, seconds, cadence),
			WriteBytesPerSecond: counterRate(previous.second, current.second, previous.secondOK, current.secondOK, seconds, cadence),
		}
	}
	s.interfaces, s.disks = s.interfaces[:0], s.disks[:0]
	for _, row := range interfaces {
		s.interfaces = append(s.interfaces, counterBaseline{row.ID, row.telemetryCounters})
	}
	for _, row := range disks {
		s.disks = append(s.disks, counterBaseline{row.ID, row.telemetryCounters})
	}
	s.previousAt = now
	return telemetry
}

func telemetryCapacity(dimension client.HostDimension, total, free uint64) (client.HostVolume, bool) {
	if total == 0 || total > maxTelemetryInteger || free > total {
		return client.HostVolume{}, false
	}
	return client.HostVolume{HostDimension: dimension, TotalBytes: total, UsedBytes: total - free}, true
}

func validHostLoad(value float64) bool {
	return value >= 0 && value <= 1_000_000 && !math.IsNaN(value)
}
