package main

import (
	"context"
	"slices"
	"strings"
	"time"
	"unsafe"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/sys/windows"
)

const (
	maxProcEntries = 65536
	maxSafeRSS     = (1 << 53) - 1
)

var getProcessMemoryInfo = windows.NewLazySystemDLL("psapi.dll").NewProc("GetProcessMemoryInfo")

// Layout of PROCESS_MEMORY_COUNTERS; workingSet is resident memory in bytes.
type processMemoryCounters struct {
	size, pageFaultCount uint32
	peakWorkingSet       uintptr
	workingSet           uintptr
	_                    [6]uintptr
}

type processCounter struct{ start, ticks uint64 }

type windowsProcess struct {
	pid  uint32
	name string
	processCounter
	rss    uint64
	hasRSS bool
}

func windowsExecutableName(input []uint16) string {
	if end := slices.Index(input, 0); end > 0 {
		name := windows.UTF16ToString(input[:end])
		if !strings.ContainsAny(name, `\/:`) {
			return name
		}
	}
	return ""
}

func (p *windowsProcess) readCounters(snapshotStart uint64) {
	h, err := windows.OpenProcess(windows.PROCESS_QUERY_LIMITED_INFORMATION, false, p.pid)
	if err != nil {
		return
	}
	defer windows.CloseHandle(h)

	var creation, exit, kernel, user windows.Filetime
	if windows.GetProcessTimes(h, &creation, &exit, &kernel, &user) != nil {
		return
	}
	// Do not attribute a newly reused PID's counters to an older Toolhelp name.
	start := filetimeTicks(creation)
	if start == 0 || start >= snapshotStart {
		return
	}
	p.processCounter = processCounter{start, filetimeTicks(kernel) + filetimeTicks(user)}
	p.rss, err = windowsWorkingSet(h)
	if err == windows.ERROR_ACCESS_DENIED {
		// The limited handle suffices on documented implementations. Older ones
		// may need VM_READ; the first handle keeps the PID from being recycled.
		h, err = windows.OpenProcess(windows.PROCESS_QUERY_INFORMATION|windows.PROCESS_VM_READ, false, p.pid)
		if err == nil {
			p.rss, err = windowsWorkingSet(h)
			windows.CloseHandle(h)
		}
	}
	p.hasRSS = err == nil && p.rss <= maxSafeRSS
}

func windowsWorkingSet(h windows.Handle) (uint64, error) {
	var memory processMemoryCounters
	memory.size = uint32(unsafe.Sizeof(memory))
	ok, _, err := getProcessMemoryInfo.Call(uintptr(h), uintptr(unsafe.Pointer(&memory)), uintptr(memory.size))
	if ok == 0 {
		return 0, err
	}
	return uint64(memory.workingSet), nil
}

func enumerateWindowsProcesses(ctx context.Context, observe func(windowsProcess)) bool {
	var now windows.Filetime
	windows.GetSystemTimeAsFileTime(&now)
	snapshotStart := filetimeTicks(now)
	h, err := windows.CreateToolhelp32Snapshot(windows.TH32CS_SNAPPROCESS, 0)
	if err != nil {
		return false
	}
	defer windows.CloseHandle(h)

	self, sawSelf, namesVisible := windows.GetCurrentProcessId(), false, true
	var entry windows.ProcessEntry32
	entry.Size = uint32(unsafe.Sizeof(entry))
	for count, err := 0, windows.Process32First(h, &entry); ; count, err = count+1, windows.Process32Next(h, &entry) {
		if err != nil {
			return err == windows.ERROR_NO_MORE_FILES && sawSelf && namesVisible
		}
		if count >= maxProcEntries || ctx.Err() != nil {
			return false
		}
		if entry.ProcessID == 0 { // Idle is not an executable.
			continue
		}
		name := windowsExecutableName(entry.ExeFile[:])
		if name == "" {
			namesVisible = false
			continue
		}
		pid := entry.ProcessID
		sawSelf = sawSelf || pid == self
		p := windowsProcess{pid: pid, name: name}
		if pid <= 1<<31-1 && client.ValidProcessName(name) {
			p.readCounters(snapshotStart)
		}
		observe(p)
	}
}

type processScanner struct {
	previous, spare map[uint32]processCounter
	previousTotal   uint64
}

type rankedProcess struct {
	pid  uint32
	name string
	rss  uint64
	cpu  float64
	rate bool
}

func rankProcess(rows *[client.MonitoringTopSize]rankedProcess, process rankedProcess, sortCPU bool) {
	for i, row := range rows {
		before := row.pid == 0
		if sortCPU {
			before = before || process.cpu > row.cpu || process.cpu == row.cpu && process.pid < row.pid
		} else {
			before = before || process.rss > row.rss || process.rss == row.rss && process.pid < row.pid
		}
		if before {
			copy(rows[i+1:], rows[i:len(rows)-1])
			rows[i] = process
			return
		}
	}
}

func processRankRows(rows *[client.MonitoringTopSize]rankedProcess) []client.MonitoringProcess {
	count := 0
	for count < len(rows) && rows[count].pid != 0 {
		count++
	}
	result := make([]client.MonitoringProcess, count)
	var rates *[client.MonitoringTopSize]float64
	for i, row := range rows[:count] {
		result[i] = client.MonitoringProcess{PID: int(row.pid), Name: row.name, RSSBytes: row.rss}
		if row.rate {
			if rates == nil {
				rates = new([client.MonitoringTopSize]float64)
			}
			rates[i] = row.cpu
			result[i].CPUPercent = &rates[i]
		}
	}
	return result
}

func (s *processScanner) scan(ctx context.Context, _ string, names []string) client.MonitoringProcesses {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	return s.scanSnapshot(ctx, windowsCPUTimes().total, names, enumerateWindowsProcesses)
}

func (s *processScanner) scanSnapshot(ctx context.Context, total uint64, names []string, enumerate func(context.Context, func(windowsProcess)) bool) client.MonitoringProcesses {
	var delta uint64
	if s.previousTotal != 0 && total > s.previousTotal {
		delta = total - s.previousTotal
	}
	if s.spare == nil {
		s.spare = make(map[uint32]processCounter)
	} else {
		clear(s.spare)
	}
	var cpu, memory [client.MonitoringTopSize]rankedProcess
	tracked := make([]client.MonitoringTrackedProcess, len(names))
	for i, name := range names {
		tracked[i] = client.MonitoringTrackedProcess{Name: name, State: "unknown"}
	}
	complete := ctx.Err() == nil && enumerate(ctx, func(p windowsProcess) {
		// Toolhelp gives basenames, even when a process denies access to its counters.
		// Match exactly as reported, including case and any .exe suffix.
		for i, name := range names {
			if p.name == name {
				tracked[i].State = "running"
				break
			}
		}
		if p.start == 0 {
			return
		}
		s.spare[p.pid] = p.processCounter
		if !p.hasRSS {
			// The wire contract requires rssBytes for both lists. Preserve the
			// CPU baseline without pretending an unavailable working set is zero.
			return
		}
		ranked := rankedProcess{pid: p.pid, name: p.name, rss: p.rss}
		if prev, ok := s.previous[p.pid]; ok && delta != 0 && prev.start == p.start && p.ticks >= prev.ticks {
			ranked.cpu = min(100, 100*float64(p.ticks-prev.ticks)/float64(delta))
			ranked.rate = true
			rankProcess(&cpu, ranked, true)
		}
		rankProcess(&memory, ranked, false)
	}) && ctx.Err() == nil
	s.previous, s.spare, s.previousTotal = s.spare, s.previous, total
	if complete {
		for i := range tracked {
			if tracked[i].State == "unknown" {
				tracked[i].State = "stopped"
			}
		}
	}
	return client.MonitoringProcesses{Complete: complete, CPU: processRankRows(&cpu), Memory: processRankRows(&memory), Tracked: tracked}
}
