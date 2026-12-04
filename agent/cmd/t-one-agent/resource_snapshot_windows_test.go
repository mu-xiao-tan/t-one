package main

import "testing"

func TestWindowsResourceSnapshotDeltasAndMissingReadings(t *testing.T) {
	var sampler resourceSampler
	first := sampler.updateSnapshot(cpuTimes{total: 200, idle: 100}, capacity{100, 25}, capacity{400, 100})
	if first == nil || first.CPUPercent != nil || first.MemoryPercent == nil || *first.MemoryPercent != 75 || first.RootDiskPercent == nil || *first.RootDiskPercent != 75 {
		t.Fatalf("first snapshot = %+v; want unavailable CPU, 75%% physical memory and disk", first)
	}
	second := sampler.updateSnapshot(cpuTimes{total: 300, idle: 125}, capacity{100, 100}, capacity{100, 101})
	if second == nil || second.CPUPercent == nil || *second.CPUPercent != 75 || second.MemoryPercent == nil || *second.MemoryPercent != 0 || second.RootDiskPercent != nil {
		t.Fatalf("second snapshot = %+v; want 75%% CPU, 0%% memory and unavailable disk", second)
	}
	if got := sampler.updateSnapshot(cpuTimes{}, capacity{}, capacity{}); got != nil {
		t.Fatalf("all readings unavailable; got %+v", got)
	}
	if got := sampler.updateSnapshot(cpuTimes{total: 500, idle: 200}, capacity{}, capacity{}); got != nil {
		t.Fatalf("CPU unexpectedly bridged a missing reading: %+v", got)
	}
	if got := sampler.updateSnapshot(cpuTimes{total: 520, idle: 221}, capacity{}, capacity{}); got != nil {
		t.Fatalf("idle grew faster than total, but got %+v", got)
	}
}

func TestWindowsMonitorSampleDoesNotPopulateLegacyHeartbeat(t *testing.T) {
	var sampler resourceSampler
	if got := sampler.sample(true); got != nil {
		t.Fatalf("legacy heartbeat snapshot = %+v; want nil", got)
	}
	got := sampler.monitorSample()
	if got == nil || got.CPUPercent != nil || got.MemoryPercent == nil || got.RootDiskPercent == nil {
		t.Fatalf("native monitor snapshot = %+v; want memory and system disk, not first-sample CPU", got)
	}
	for name, value := range map[string]float64{"memory": *got.MemoryPercent, "disk": *got.RootDiskPercent} {
		if !(value >= 0 && value <= 100) {
			t.Errorf("%s usage = %v; want 0–100%%", name, value)
		}
	}
	if got := sampler.sample(true); got != nil {
		t.Fatalf("legacy heartbeat snapshot after collection = %+v; want nil", got)
	}
}
