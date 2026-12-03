package main

import "testing"

func TestResourceUsageFollowsLinuxCounters(t *testing.T) {
	first := cpuCounters([]byte("cpu  100 20 50 700 30 0 0 0 10 2"))
	second := cpuCounters([]byte("cpu  110 20 55 730 35 0 0 0 14 2"))
	if got, ok := cpuUsage(first, second); !ok || got != 30 {
		t.Fatalf("CPU = %v, valid = %v; want 30%% excluding iowait and not double-counting guests", got, ok)
	}
	if _, ok := cpuUsage(cpuTimes{}, first); ok {
		t.Fatal("first sample must not report 0% CPU")
	}
	if _, ok := cpuUsage(second, first); ok {
		t.Fatal("reset counters must not report CPU usage")
	}
	idle := cpuCounters([]byte("cpu  110 20 55 740 35 0 0 0"))
	if got, ok := cpuUsage(second, idle); !ok || got != 0 {
		t.Fatalf("fully idle interval must report a real 0%%, got %v, valid = %v", got, ok)
	}

	if got, ok := memoryUsage([]byte("MemTotal:       8000 kB\nMemFree:          25 kB\nMemAvailable:   5000 kB\n")); !ok || got != 37.5 {
		t.Fatalf("memory = %v, valid = %v; want 37.5%% based on MemAvailable", got, ok)
	}
	if _, ok := memoryUsage([]byte("MemTotal: 8000 kB\nMemFree: 25 kB\n")); ok {
		t.Fatal("MemFree must not stand in for a missing MemAvailable")
	}

	if got, ok := diskUsage(100, 40, 36); !ok || got != 62.5 {
		t.Fatalf("disk = %v, valid = %v; want 62.5%% excluding reserved blocks from capacity", got, ok)
	}
}
