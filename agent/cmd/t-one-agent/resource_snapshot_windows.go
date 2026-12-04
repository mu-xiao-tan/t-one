package main

import (
	"unsafe"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/sys/windows"
)

var (
	monitoringKernel32           = windows.NewLazySystemDLL("kernel32.dll")
	getSystemTimes               = monitoringKernel32.NewProc("GetSystemTimes")
	getActiveProcessorGroupCount = monitoringKernel32.NewProc("GetActiveProcessorGroupCount")
	globalMemoryStatusEx         = monitoringKernel32.NewProc("GlobalMemoryStatusEx")
)

type cpuTimes struct{ total, idle uint64 }

func filetimeTicks(ft windows.Filetime) uint64 {
	return uint64(ft.HighDateTime)<<32 | uint64(ft.LowDateTime)
}

func windowsCPUTimes() cpuTimes {
	groups, _, _ := getActiveProcessorGroupCount.Call()
	if uint16(groups) != 1 {
		// GetSystemTimes covers only the calling thread's primary group on multi-group hosts.
		return cpuTimes{}
	}
	var idle, kernel, user windows.Filetime
	ok, _, _ := getSystemTimes.Call(uintptr(unsafe.Pointer(&idle)), uintptr(unsafe.Pointer(&kernel)), uintptr(unsafe.Pointer(&user)))
	if ok == 0 {
		return cpuTimes{}
	}
	// Kernel time already includes idle time. All counters are in 100 ns ticks.
	return cpuTimes{total: filetimeTicks(kernel) + filetimeTicks(user), idle: filetimeTicks(idle)}
}

func cpuUsage(previous, current cpuTimes) (float64, bool) {
	if previous.total == 0 || current.total <= previous.total || current.idle < previous.idle {
		return 0, false
	}
	return (capacity{current.total - previous.total, current.idle - previous.idle}).percentUsed()
}

type capacity struct{ total, available uint64 }

func (c capacity) percentUsed() (float64, bool) {
	if c.total == 0 || c.available > c.total {
		return 0, false
	}
	return 100 * float64(c.total-c.available) / float64(c.total), true
}

// Layout of MEMORYSTATUSEX; only physical capacity and availability are used.
type memoryStatusEx struct {
	length, memoryLoad   uint32
	totalPhys, availPhys uint64
	_                    [5]uint64
}

func windowsMemory() capacity {
	var status memoryStatusEx
	status.length = uint32(unsafe.Sizeof(status))
	ok, _, _ := globalMemoryStatusEx.Call(uintptr(unsafe.Pointer(&status)))
	if ok == 0 {
		return capacity{}
	}
	return capacity{status.totalPhys, status.availPhys}
}

type resourceSampler struct {
	previous        cpuTimes
	systemDirectory *uint16
	values          [3]float64
	snapshot        client.ResourceSnapshot
}

// Windows does not send the legacy resource snapshot in heartbeats.
func (*resourceSampler) sample(bool) *client.ResourceSnapshot { return nil }

func (s *resourceSampler) systemDiskSpace() (disk capacity) {
	if s.systemDirectory == nil {
		path, err := windows.GetSystemWindowsDirectory()
		if err != nil || path == "" {
			return capacity{}
		}
		s.systemDirectory, err = windows.UTF16PtrFromString(path)
		if err != nil {
			return capacity{}
		}
	}
	// Any directory on the volume suffices. Both values use the same caller quota scope.
	if windows.GetDiskFreeSpaceEx(s.systemDirectory, &disk.available, &disk.total, nil) != nil {
		return capacity{}
	}
	return disk
}

func (s *resourceSampler) monitorSample() *client.ResourceSnapshot {
	return s.updateSnapshot(windowsCPUTimes(), windowsMemory(), s.systemDiskSpace())
}

// Returned storage is reused; the monitoring worker copies the values it retains.
func (s *resourceSampler) updateSnapshot(current cpuTimes, memory, disk capacity) *client.ResourceSnapshot {
	s.snapshot = client.ResourceSnapshot{}
	if value, ok := cpuUsage(s.previous, current); ok {
		s.values[0] = value
		s.snapshot.CPUPercent = &s.values[0]
	}
	s.previous = current
	if value, ok := memory.percentUsed(); ok {
		s.values[1] = value
		s.snapshot.MemoryPercent = &s.values[1]
	}
	if value, ok := disk.percentUsed(); ok {
		s.values[2] = value
		s.snapshot.RootDiskPercent = &s.values[2]
	}
	if s.snapshot == (client.ResourceSnapshot{}) {
		return nil
	}
	return &s.snapshot
}
