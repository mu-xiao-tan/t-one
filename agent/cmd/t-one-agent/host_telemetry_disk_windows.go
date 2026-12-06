package main

import (
	"strings"
	"unsafe"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/sys/windows"
)

var (
	telemetryPDH        = windows.NewLazySystemDLL("pdh.dll")
	pdhOpenQuery        = telemetryPDH.NewProc("PdhOpenQueryW")
	pdhCloseQuery       = telemetryPDH.NewProc("PdhCloseQuery")
	pdhAddCounter       = telemetryPDH.NewProc("PdhAddEnglishCounterW")
	pdhCollectQueryData = telemetryPDH.NewProc("PdhCollectQueryData")
	pdhRawCounterArray  = telemetryPDH.NewProc("PdhGetRawCounterArrayW")
)

// PdhGetRawCounterArrayW 返回的 PDH_RAW_COUNTER_ITEM_W（x64）。
type rawDiskCounter struct {
	name   *uint16
	status uint32
	_      windows.Filetime
	first  int64
	_      int64
	_      uint32
}

func readWindowsDiskCounters(counter uintptr, use func(string, uint64)) {
	const pdhMoreData = 0x800007D2
	var size, count uint32
	if result, _, _ := pdhRawCounterArray.Call(counter, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), 0); uint32(result) != pdhMoreData || size == 0 || size > 64<<10 {
		return
	}
	buf := make([]uint64, (size+7)/8) // 保证原生结构首地址按 8 字节对齐。
	if result, _, _ := pdhRawCounterArray.Call(counter, uintptr(unsafe.Pointer(&size)), uintptr(unsafe.Pointer(&count)), uintptr(unsafe.Pointer(&buf[0]))); result != 0 || uint64(size) > uint64(len(buf))*8 || uint64(count)*uint64(unsafe.Sizeof(rawDiskCounter{})) > uint64(size) {
		return
	}
	for _, item := range unsafe.Slice((*rawDiskCounter)(unsafe.Pointer(&buf[0])), count) {
		if item.name == nil || item.status > 1 || item.first < 0 {
			continue
		}
		// PDH 实例标识紧随结构体数组，且是缓冲区内的 UTF-16 字符串。
		start, ptr := uintptr(unsafe.Pointer(&buf[0])), uintptr(unsafe.Pointer(item.name))
		if ptr < start || ptr-start >= uintptr(size) || (ptr-start)%2 != 0 {
			continue
		}
		text := unsafe.Slice(item.name, (uintptr(size)-(ptr-start))/2)
		name := windows.UTF16ToString(text)
		if name != "" && !strings.EqualFold(name, "_Total") {
			use(name, uint64(item.first))
		}
	}
}

func hostDiskCounters() []diskReading {
	for _, proc := range [...]*windows.LazyProc{pdhOpenQuery, pdhCloseQuery, pdhAddCounter, pdhCollectQueryData, pdhRawCounterArray} {
		if proc.Find() != nil {
			return nil
		}
	}
	// 仅查询已启用的系统计数器，不调用会启用或重置磁盘性能计数的 IOCTL。
	var query uintptr
	if status, _, _ := pdhOpenQuery.Call(0, 0, uintptr(unsafe.Pointer(&query))); status != 0 {
		return nil
	}
	defer pdhCloseQuery.Call(query)
	var counters [2]uintptr
	for i, path := range [...]string{`\PhysicalDisk(*)\Disk Read Bytes/sec`, `\PhysicalDisk(*)\Disk Write Bytes/sec`} {
		text, _ := windows.UTF16PtrFromString(path)
		if status, _, _ := pdhAddCounter.Call(query, uintptr(unsafe.Pointer(text)), 0, uintptr(unsafe.Pointer(&counters[i]))); status != 0 {
			counters[i] = 0
		}
	}
	if status, _, _ := pdhCollectQueryData.Call(query); status != 0 {
		return nil
	}
	rows := make([]diskReading, 0, client.HostTelemetryDimensions)
	var names [client.HostTelemetryDimensions]string
	for direction, counter := range counters {
		if counter == 0 {
			continue
		}
		readWindowsDiskCounters(counter, func(name string, value uint64) {
			index := 0
			for index < len(rows) && names[index] != name {
				index++
			}
			if index == len(rows) {
				if index >= len(names) {
					return
				}
				rows = append(rows, diskReading{HostDimension: telemetryDimension(name, name)})
				names[index] = name
			}
			if direction == 0 {
				rows[index].first, rows[index].firstOK = value, true
			} else {
				rows[index].second, rows[index].secondOK = value, true
			}
		})
	}
	return rows
}
