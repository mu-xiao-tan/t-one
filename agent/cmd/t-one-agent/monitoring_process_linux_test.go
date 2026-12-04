package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestMonitoringProcessRankingsAndRestrictedVisibility(t *testing.T) {
	root := t.TempDir()
	put := func(path, value string) {
		t.Helper()
		filename := filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(filename), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filename, []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	proc := func(pid int, name string, state byte, ticks, start, pages int) {
		t.Helper()
		put(fmt.Sprintf("%d/stat", pid), fmt.Sprintf("%d (%s) %c 0 0 0 0 0 0 0 0 0 0 %d 0 0 0 0 0 1 0 %d 0 %d 0\n", pid, name, state, ticks, start, pages))
	}
	mount := func(options string) {
		put("self/mountinfo", fmt.Sprintf("23 10 0:20 / %s rw - proc proc rw%s\n", root, options))
	}
	mount("")
	put("stat", "cpu 100 0 0 100 0 0 0 0\n")
	proc(10, "worker) io", 'S', 10, 100, 2)
	proc(20, "db", 'S', 50, 110, 10)
	proc(30, "reused", 'S', 65, 120, 1)
	proc(40, "zombie", 'Z', 0, 130, 20)
	// These files must not be used as names or included in reports.
	put("10/cmdline", "unrelated-command --hidden-arg\x00")
	put("10/environ", "PRIVATE_VALUE=do-not-collect\x00")

	var scanner processScanner
	names := []string{"worker) io", "worker", "DB", "zombie"}
	first := scanner.scan(context.Background(), root, names)
	if !first.Complete || len(first.CPU) != 0 || len(first.Memory) != 3 || first.Memory[0].PID != 20 || first.Memory[0].CPUPercent != nil {
		t.Fatalf("initial RSS ranking=%+v, CPU ranking=%+v, complete=%v", first.Memory, first.CPU, first.Complete)
	}
	for i, want := range []string{"running", "stopped", "stopped", "stopped"} {
		if got := first.Tracked[i]; got.Name != names[i] || got.State != want {
			t.Fatalf("initial tracked row = %+v, want %q %q", got, names[i], want)
		}
	}

	mount(",hidepid=2")
	put("stat", "cpu 140 0 0 160 0 0 0 0\n")
	proc(10, "worker) io", 'S', 40, 100, 2)
	proc(20, "db", 'S', 60, 110, 10)
	proc(30, "reused", 'R', 90, 900, 1)
	got := scanner.scan(context.Background(), root, names)
	if got.Complete || len(got.CPU) != 2 || got.CPU[0].PID != 10 || got.CPU[0].Name != "worker) io" || got.CPU[0].CPUPercent == nil || *got.CPU[0].CPUPercent != 30 || got.CPU[1].PID != 20 {
		t.Fatalf("unexpected CPU ranking or visibility: %+v", got)
	}
	if len(got.Memory) != 3 || got.Memory[0].PID != 20 || got.Memory[0].RSSBytes != uint64(10*os.Getpagesize()) || got.Memory[2].PID != 30 || got.Memory[2].CPUPercent != nil {
		t.Fatalf("unexpected memory ranking or reused PID rate: %+v", got.Memory)
	}
	for i, want := range []string{"running", "unknown", "unknown", "unknown"} {
		if got := got.Tracked[i]; got.State != want {
			t.Fatalf("restricted visibility tracked row = %+v, want %q", got, want)
		}
	}
}
