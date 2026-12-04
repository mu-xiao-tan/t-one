package client

import (
	"context"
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
	Revision     int64                `json:"revision"`
	ProcessNames []string             `json:"processNames"`
	ProbeURLs    []string             `json:"probeUrls"`
	Thresholds   MonitoringThresholds `json:"thresholds"`
	Notify       bool                 `json:"notify"`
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
	return true
}

type MonitoringSample struct {
	At int64 `json:"at"`
	ResourceSnapshot
}

type MonitoringReport struct {
	ID      string             `json:"id"`
	Samples []MonitoringSample `json:"samples"`
	Live    *MonitoringLive    `json:"live,omitempty"`
}

type MonitoringLive struct {
	At        int64               `json:"at"`
	Revision  int64               `json:"revision"`
	Resources *ResourceSnapshot   `json:"resources"`
	Processes MonitoringProcesses `json:"processes"`
	Probes    []MonitoringProbe   `json:"probes"`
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
