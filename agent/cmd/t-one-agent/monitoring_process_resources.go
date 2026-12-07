package main

import "github.com/mu-xiao-tan/t-one/agent/internal/client"

// A snapshot aggregates each configured executable name across all its instances;
// PIDs are used only in the scanner's in-memory CPU delta and never enter history.
type processResources struct {
	names []string
	rows  [16]struct {
		cpu        float64
		rss        uint64
		seen       bool
		cpuMissing bool
		rssMissing bool
	}
	count    int
	complete bool
}

func (r *processResources) observe(name string, cpu float64, hasCPU bool, rss uint64, hasRSS bool) {
	r.count++
	for i, candidate := range r.names {
		if candidate != name {
			continue
		}
		row := &r.rows[i]
		row.seen = true
		row.cpuMissing = row.cpuMissing || !hasCPU
		row.cpu += cpu
		if !hasRSS || rss > maxSafeRSS-row.rss {
			row.rssMissing = true
		} else {
			row.rss += rss
		}
		break
	}
}

func (r *processResources) addTo(sample *client.MonitoringSample) {
	if !r.complete {
		return
	}
	sample.ProcessCount = &r.count
	for i, name := range r.names {
		row := r.rows[i]
		// Absence or an unreadable counter is not a measured zero.
		if !row.seen || row.cpuMissing && row.rssMissing {
			continue
		}
		reading := client.MonitoringProcessResource{Name: name}
		if !row.cpuMissing {
			reading.CPUPercent = new(min(100, row.cpu))
		}
		if !row.rssMissing {
			reading.RSSBytes = new(row.rss)
		}
		sample.ProcessResources = append(sample.ProcessResources, reading)
	}
}
