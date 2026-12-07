package main

import (
	"context"
	"strings"
	"time"
	"unsafe"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/sys/windows"
)

const (
	maxProcEntries      = 65536
	maxProcSnapshotSize = 32 << 20
	maxSafeRSS          = (1 << 53) - 1
)

type processCounter struct{ start, ticks uint64 }

type windowsProcess struct {
	pid  uint32
	name string
	processCounter
	rss    uint64
	hasRSS bool
}

func windowsExecutableName(name windows.NTUnicodeString, entry []byte) string {
	if name.Length == 0 || name.Length%2 != 0 || name.Length > name.MaximumLength || int(name.Length) > len(entry) || name.Buffer == nil {
		return ""
	}
	start := uintptr(unsafe.Pointer(&entry[0]))
	address := uintptr(unsafe.Pointer(name.Buffer))
	if address < start || address%2 != 0 || address-start > uintptr(len(entry))-uintptr(name.Length) {
		return ""
	}
	nameText := windows.UTF16ToString(unsafe.Slice(name.Buffer, int(name.Length)/2))
	if strings.ContainsAny(nameText, `\/:`) {
		return ""
	}
	return nameText
}

// SystemProcessInformation 同时返回进程名、CPU 时间和工作集；无需打开其他账户的进程句柄。
func (s *processScanner) enumerateWindowsProcesses(ctx context.Context, observe func(windowsProcess)) bool {
	if s.snapshot == nil {
		s.snapshot = make([]byte, 64<<10)
	}
	for ctx.Err() == nil {
		var size uint32
		err := windows.NtQuerySystemInformation(windows.SystemProcessInformation, unsafe.Pointer(&s.snapshot[0]), uint32(len(s.snapshot)), &size)
		if err == windows.STATUS_INFO_LENGTH_MISMATCH {
			if size > maxProcSnapshotSize || len(s.snapshot) == maxProcSnapshotSize {
				return false
			}
			s.snapshot = make([]byte, min(max(2*len(s.snapshot), int(size)), maxProcSnapshotSize))
			continue
		}
		if err != nil || size > uint32(len(s.snapshot)) {
			return false
		}
		return visitWindowsProcessSnapshot(ctx, s.snapshot[:size], windows.GetCurrentProcessId(), observe)
	}
	return false
}

func visitWindowsProcessSnapshot(ctx context.Context, data []byte, self uint32, observe func(windowsProcess)) bool {
	const header = int(unsafe.Sizeof(windows.SYSTEM_PROCESS_INFORMATION{}))
	const alignment = int(unsafe.Alignof(windows.SYSTEM_PROCESS_INFORMATION{}))
	var sawSelf bool
	namesVisible := true
	for count := 0; count < maxProcEntries && len(data) >= header && ctx.Err() == nil; count++ {
		info := (*windows.SYSTEM_PROCESS_INFORMATION)(unsafe.Pointer(&data[0]))
		length := len(data)
		if next := info.NextEntryOffset; next != 0 {
			if next < uint32(header) || next%uint32(alignment) != 0 || uint64(next)+uint64(header) > uint64(length) {
				return false
			}
			length = int(next)
		}
		if pid := info.UniqueProcessID; pid != 0 { // 跳过不属于可执行进程的 Idle。
			name := windowsExecutableName(info.ImageName, data[:length])
			if name == "" {
				namesVisible = false
			} else if pid <= 1<<31-1 && client.ValidProcessName(name) {
				sawSelf = sawSelf || pid == uintptr(self)
				p := windowsProcess{pid: uint32(pid), name: name, rss: uint64(info.WorkingSetSize), hasRSS: uint64(info.WorkingSetSize) <= maxSafeRSS}
				if info.CreateTime > 0 && info.KernelTime >= 0 && info.UserTime >= 0 {
					p.processCounter = processCounter{uint64(info.CreateTime), uint64(info.KernelTime) + uint64(info.UserTime)}
				}
				observe(p)
			}
		}
		if info.NextEntryOffset == 0 {
			return sawSelf && namesVisible
		}
		data = data[length:]
	}
	return false
}

type processScanner struct {
	previous, spare map[uint32]processCounter
	previousTotal   uint64
	snapshot        []byte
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
	return s.scanResources(ctx, "", names, nil)
}

func (s *processScanner) scanResources(ctx context.Context, _ string, names []string, history *processResources) client.MonitoringProcesses {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	return s.scanSnapshotResources(ctx, windowsCPUTimes().total, names, s.enumerateWindowsProcesses, history)
}

func (s *processScanner) scanSnapshot(ctx context.Context, total uint64, names []string, enumerate func(context.Context, func(windowsProcess)) bool) client.MonitoringProcesses {
	return s.scanSnapshotResources(ctx, total, names, enumerate, nil)
}

func (s *processScanner) scanSnapshotResources(ctx context.Context, total uint64, names []string, enumerate func(context.Context, func(windowsProcess)) bool, history *processResources) client.MonitoringProcesses {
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
		// 按快照中的可执行文件名精确匹配，区分大小写并保留 .exe 后缀。
		for i, name := range names {
			if p.name == name {
				tracked[i].State = "running"
				break
			}
		}
		if p.start != 0 {
			s.spare[p.pid] = p.processCounter
		}
		ranked := rankedProcess{pid: p.pid, name: p.name, rss: p.rss}
		if prev, ok := s.previous[p.pid]; ok && p.start != 0 && delta != 0 && prev.start == p.start && p.ticks >= prev.ticks {
			ranked.cpu = min(100, 100*float64(p.ticks-prev.ticks)/float64(delta))
			ranked.rate = true
		}
		if history != nil {
			history.observe(p.name, ranked.cpu, ranked.rate, p.rss, p.hasRSS)
		} else if p.hasRSS {
			// 两张榜的协议均需要真实工作集；不把缺测伪装成零。
			if ranked.rate {
				rankProcess(&cpu, ranked, true)
			}
			rankProcess(&memory, ranked, false)
		}
	}) && ctx.Err() == nil
	s.previous, s.spare, s.previousTotal = s.spare, s.previous, total
	if history != nil {
		history.complete = complete
		return client.MonitoringProcesses{}
	}
	if complete {
		for i := range tracked {
			if tracked[i].State == "unknown" {
				tracked[i].State = "stopped"
			}
		}
	}
	return client.MonitoringProcesses{Complete: complete, CPU: processRankRows(&cpu), Memory: processRankRows(&memory), Tracked: tracked}
}
