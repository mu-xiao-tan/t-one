package client

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

const (
	MonitoringBatchSize = 30
	MonitoringTopSize   = 5
)

type MonitoringPolicy struct {
	Revision              int64                `json:"revision"`
	ProcessNames          []string             `json:"processNames"`
	ProbeURLs             []string             `json:"probeUrls"`
	Thresholds            MonitoringThresholds `json:"thresholds"`
	Notify                bool                 `json:"notify"`
	TelemetryVersion      int                  `json:"telemetryVersion,omitempty"`
	SampleIntervalSeconds int                  `json:"sampleIntervalSeconds,omitempty"`
	TrackedResources      []string             `json:"trackedResources,omitempty"`
}

type MonitoringThresholds struct {
	CPU    *float64 `json:"cpu"`
	Memory *float64 `json:"memory"`
	Disk   *float64 `json:"disk"`
}

func ValidProcessName(name string) bool {
	return name != "" && len(name) <= 64 && utf8.ValidString(name) &&
		strings.TrimFunc(name, func(r rune) bool { return unicode.IsSpace(r) || r == '\uFEFF' }) == name &&
		strings.IndexFunc(name, unicode.IsControl) < 0
}

func (p *MonitoringPolicy) valid() bool {
	if p.Revision < 0 || p.Revision > 1<<31-1 || p.ProcessNames == nil || len(p.ProcessNames) > 16 || p.ProbeURLs == nil || len(p.ProbeURLs) > 4 {
		return false
	}
	for i, name := range p.ProcessNames {
		if !ValidProcessName(name) || slices.Contains(p.ProcessNames[:i], name) {
			return false
		}
	}
	for i, target := range p.ProbeURLs {
		if target == "" || len(target) > 240 || slices.Contains(p.ProbeURLs[:i], target) {
			return false
		}
	}
	for _, value := range []*float64{p.Thresholds.CPU, p.Thresholds.Memory, p.Thresholds.Disk} {
		if value != nil && (*value < 0 || *value > 100) {
			return false
		}
	}
	if p.SampleIntervalSeconds != 0 && !ValidMonitoringInterval(p.SampleIntervalSeconds) || len(p.TrackedResources) > 16 {
		return false
	}
	for i, name := range p.TrackedResources {
		if !ValidProcessName(name) || slices.Contains(p.TrackedResources[:i], name) {
			return false
		}
	}
	return true
}

func ValidMonitoringInterval(seconds int) bool {
	return seconds >= 5 && seconds <= 60 && 86400%seconds == 0
}

type MonitoringSample struct {
	At int64 `json:"at"`
	ResourceSnapshot
	Telemetry        *HostTelemetry              `json:"telemetry,omitempty"`
	SpanSeconds      int                         `json:"spanSeconds,omitempty"`
	ProcessCount     *int                        `json:"processCount,omitempty"`
	ProcessResources []MonitoringProcessResource `json:"processResources,omitempty"`
}

const MonitoringSecondsFormat = "seconds"

type MonitoringProcessResource struct {
	Name       string   `json:"name"`
	CPUPercent *float64 `json:"cpuPercent"`
	RSSBytes   *uint64  `json:"rssBytes"`
}

type MonitoringReport struct {
	ID      string             `json:"id"`
	Format  string             `json:"format,omitempty"`
	Samples []MonitoringSample `json:"samples"`
	Live    *MonitoringLive    `json:"live,omitempty"`
}

type MonitoringLive struct {
	At        int64               `json:"at"`
	Revision  int64               `json:"revision"`
	Resources *ResourceSnapshot   `json:"resources"`
	Processes MonitoringProcesses `json:"processes"`
	Probes    []MonitoringProbe   `json:"probes"`
	Telemetry *HostTelemetry      `json:"telemetry,omitempty"`
}

// HostTelemetry 仅在服务端明确支持版本 1 后发送。
type HostTelemetry struct {
	Load       *HostLoad       `json:"load"`
	Volumes    []HostVolume    `json:"volumes"`
	Interfaces []HostInterface `json:"interfaces"`
	DiskIO     []HostDiskIO    `json:"diskIo"`
}

const HostTelemetryDimensions = 8

type HostLoad struct {
	One     float64 `json:"one"`
	Five    float64 `json:"five"`
	Fifteen float64 `json:"fifteen"`
}

type HostDimension struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

type HostVolume struct {
	HostDimension
	TotalBytes uint64 `json:"totalBytes"`
	UsedBytes  uint64 `json:"usedBytes"`
}

type HostInterface struct {
	HostDimension
	RXBytes          *uint64  `json:"rxBytes"`
	TXBytes          *uint64  `json:"txBytes"`
	RXBytesPerSecond *float64 `json:"rxBytesPerSecond"`
	TXBytesPerSecond *float64 `json:"txBytesPerSecond"`
	RXLinkBits       *uint64  `json:"rxLinkBitsPerSecond"`
	TXLinkBits       *uint64  `json:"txLinkBitsPerSecond"`
}

type HostDiskIO struct {
	HostDimension
	ReadBytesPerSecond  *float64 `json:"readBytesPerSecond"`
	WriteBytesPerSecond *float64 `json:"writeBytesPerSecond"`
}

// ForMonitoringPolicy 降级时旧服务端只接收原字段；两种有效载荷不能使用同一个回执 ID。
func (report MonitoringReport) ForMonitoringPolicy(policy *MonitoringPolicy) MonitoringReport {
	if policy != nil && policy.TelemetryVersion == 1 {
		return report
	}
	if report.Live != nil && report.Live.Telemetry != nil {
		live := *report.Live
		live.Telemetry = nil
		report.Live = &live
	}
	if slices.ContainsFunc(report.Samples, func(sample MonitoringSample) bool { return sample.Telemetry != nil }) {
		report.Samples = slices.Clone(report.Samples)
		for i := range report.Samples {
			report.Samples[i].Telemetry = nil
		}
		// 降级报文的 ID 也稳定可重试，但不会与完整报文共享同一个回执。
		hash := sha256.Sum256([]byte("legacy-host-monitoring:" + report.ID))
		hash[6] = hash[6]&0x0f | 0x40
		hash[8] = hash[8]&0x3f | 0x80
		var id [36]byte
		hex.Encode(id[:8], hash[:4])
		hex.Encode(id[9:13], hash[4:6])
		hex.Encode(id[14:18], hash[6:8])
		hex.Encode(id[19:23], hash[8:10])
		hex.Encode(id[24:], hash[10:16])
		id[8], id[13], id[18], id[23] = '-', '-', '-', '-'
		report.ID = string(id[:])
	}
	return report
}

type MonitoringProcesses struct {
	Complete bool                       `json:"complete"`
	CPU      []MonitoringProcess        `json:"cpu"`
	Memory   []MonitoringProcess        `json:"memory"`
	Tracked  []MonitoringTrackedProcess `json:"tracked"`
}

type MonitoringProcess struct {
	PID        int      `json:"pid"`
	Name       string   `json:"name"`
	CPUPercent *float64 `json:"cpuPercent"`
	RSSBytes   uint64   `json:"rssBytes"`
}

type MonitoringTrackedProcess struct {
	Name  string `json:"name"`
	State string `json:"state"`
}

type MonitoringProbe struct {
	URL        string  `json:"url"`
	Status     *int    `json:"status"`
	DurationMS *int64  `json:"durationMs"`
	Error      *string `json:"error"`
}

func (t *Transport) ReportMonitoring(ctx context.Context, server, credential string, report MonitoringReport) error {
	data, err := postWithStatus[struct {
		OK bool `json:"ok"`
	}](ctx, t, server, "monitoring", credential, report, false)
	if err == nil && !data.OK {
		return fmt.Errorf("天王看板未确认监测回执")
	}
	return err
}
