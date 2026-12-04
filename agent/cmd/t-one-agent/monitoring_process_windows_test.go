package main

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf16"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestWindowsProcessRankingsUseMachineDeltasAndProcessIdentity(t *testing.T) {
	var scanner processScanner
	processes := []windowsProcess{
		{pid: 40, name: "worker.exe", processCounter: processCounter{10, 200}, rss: 400, hasRSS: true},
		{pid: 10, name: "db.exe", processCounter: processCounter{20, 300}, rss: 500, hasRSS: true},
		{pid: 20, name: "reused.exe", processCounter: processCounter{30, 50}, rss: 600, hasRSS: true},
		{pid: 70, name: "other.exe", processCounter: processCounter{40, 100}, rss: 200, hasRSS: true},
		{pid: 50, name: "other.exe", processCounter: processCounter{41, 100}, rss: 200, hasRSS: true},
		{pid: 60, name: "other.exe", processCounter: processCounter{42, 100}, rss: 200, hasRSS: true},
		{pid: 80, name: "other.exe", processCounter: processCounter{43, 100}, rss: 200, hasRSS: true},
	}
	enumerate := func(_ context.Context, observe func(windowsProcess)) bool {
		for _, p := range processes {
			observe(p)
		}
		return true
	}
	pids := func(rows []client.MonitoringProcess) []int {
		got := make([]int, 0, len(rows))
		for _, row := range rows {
			got = append(got, row.PID)
		}
		return got
	}

	ctx := context.Background()
	first := scanner.scanSnapshot(ctx, 1000, nil, enumerate)
	if len(first.CPU) != 0 || !slices.Equal(pids(first.Memory), []int{20, 10, 40, 50, 60}) || first.Memory[0].CPUPercent != nil {
		t.Fatalf("first ranks = %+v; want only RSS top five", first)
	}
	processes[0].ticks = 600
	processes[1].ticks = 500
	processes[2].processCounter = processCounter{99, 800}
	second := scanner.scanSnapshot(ctx, 2000, nil, enumerate)
	if !slices.Equal(pids(second.CPU), []int{40, 10, 50, 60, 70}) || !slices.Equal(pids(second.Memory), []int{20, 10, 40, 50, 60}) {
		t.Fatalf("second ranks = %+v; want CPU/RSS independently ordered and capped at five", second)
	}
	for i, want := range []float64{40, 20, 0, 0, 0} {
		if got := second.CPU[i].CPUPercent; got == nil || *got != want {
			t.Errorf("CPU rank %d = %+v; want %v%%", i, second.CPU[i], want)
		}
	}
	if got := second.Memory[0]; got.Name != "reused.exe" || got.RSSBytes != 600 || got.CPUPercent != nil {
		t.Fatalf("new process reusing PID 20 = %+v; want fresh RSS but no CPU delta", got)
	}
	if got := scanner.scanSnapshot(ctx, 0, nil, enumerate); len(got.CPU) != 0 || got.Memory[0].CPUPercent != nil {
		t.Fatalf("rankings with system total unavailable show CPU: %+v", got)
	}
}

func TestWindowsMissingWorkingSetOmitsRanksButKeepsCPUHistory(t *testing.T) {
	var scanner processScanner
	ctx := context.Background()
	p := windowsProcess{pid: 17, name: "worker.exe", processCounter: processCounter{10, 20}}
	enumerate := func(_ context.Context, observe func(windowsProcess)) bool {
		observe(p)
		return true
	}
	first := scanner.scanSnapshot(ctx, 100, []string{p.name}, enumerate)
	if len(first.CPU) != 0 || len(first.Memory) != 0 || len(first.Tracked) != 1 || first.Tracked[0].State != "running" {
		t.Fatalf("first result = %+v; missing working set must not hide a visible process or invent ranks", first)
	}
	p.ticks, p.rss, p.hasRSS = 70, 1024, true
	second := scanner.scanSnapshot(ctx, 200, nil, enumerate)
	if len(second.CPU) != 1 || second.CPU[0].RSSBytes != 1024 || second.CPU[0].CPUPercent == nil || *second.CPU[0].CPUPercent != 50 {
		t.Fatalf("second result = %+v; want real RSS and CPU delta from the previous scan", second)
	}
}

func TestWindowsProcessTrackingDoesNotInferAbsenceFromIncompleteSnapshot(t *testing.T) {
	var scanner processScanner
	// This process is visible by basename, but has no readable counters.
	names := []string{"Worker.exe", "worker.exe", "Worker", "absent.exe"}
	for _, tc := range []struct {
		name     string
		complete bool
		cancel   bool
		want     []string
	}{
		{"complete names", true, false, []string{"running", "stopped", "stopped", "stopped"}},
		{"incomplete names", false, false, []string{"running", "unknown", "unknown", "unknown"}},
		{"canceled before end", false, true, []string{"running", "unknown", "unknown", "unknown"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			got := scanner.scanSnapshot(ctx, 100, names, func(_ context.Context, observe func(windowsProcess)) bool {
				observe(windowsProcess{pid: 77, name: "Worker.exe"})
				if tc.cancel {
					cancel()
					return true // Cancellation takes precedence over normal enumeration completion.
				}
				return tc.complete
			})
			if got.Complete != tc.complete || len(got.CPU) != 0 || len(got.Memory) != 0 || len(got.Tracked) != len(names) {
				t.Fatalf("unexpected result: %+v", got)
			}
			for i, row := range got.Tracked {
				if row.Name != names[i] || row.State != tc.want[i] {
					t.Errorf("tracked row = %+v; want %q %q", row, names[i], tc.want[i])
				}
			}
		})
	}
}

func TestWindowsProcessNamesCannotIncludePaths(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{"工作.exe\x00", "工作.exe"},
		{"worker.exe", ""}, // Must be NUL-terminated, or may be truncated.
		{`C:\private\worker.exe` + "\x00", ""},
		{"private/worker.exe\x00", ""},
	} {
		if got := windowsExecutableName(utf16.Encode([]rune(tc.input))); got != tc.want {
			t.Errorf("basename for %q = %q; want %q", tc.input, got, tc.want)
		}
	}
}

func TestWindowsToolhelpReadsCurrentExecutableAndWorkingSet(t *testing.T) {
	path, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	var self windowsProcess
	enumerateWindowsProcesses(ctx, func(p windowsProcess) {
		if p.pid == uint32(os.Getpid()) {
			self = p
		}
	})
	if want := filepath.Base(path); !strings.EqualFold(self.name, want) || self.start == 0 || !self.hasRSS || self.rss == 0 {
		t.Fatalf("native observation = %+v; want basename %q with creation and working-set counters", self, want)
	}
}
