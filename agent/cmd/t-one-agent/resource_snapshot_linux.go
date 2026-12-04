package main

import (
	"bytes"
	"os"
	"strconv"
	"syscall"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

type cpuTimes struct{ total, idle uint64 }

// cpuCounters 只读整机行；guest 和 guest_nice 已分别计入 user 和 nice。
func cpuCounters(line []byte) (result cpuTimes) {
	index := 0
	for field := range bytes.FieldsSeq(line) {
		if index == 0 {
			if !bytes.Equal(field, []byte("cpu")) {
				return cpuTimes{}
			}
		} else {
			value, err := strconv.ParseUint(string(field), 10, 64)
			if err != nil || value > ^uint64(0)-result.total {
				return cpuTimes{}
			}
			result.total += value
			if index == 4 || index == 5 {
				result.idle += value
			}
		}
		if index == 8 {
			return result
		}
		index++
	}
	return cpuTimes{}
}

func cpuUsage(previous, current cpuTimes) (float64, bool) {
	if previous.total == 0 || current.total <= previous.total || current.idle < previous.idle {
		return 0, false
	}
	total, idle := current.total-previous.total, current.idle-previous.idle
	if idle > total {
		return 0, false
	}
	return usagePercent(total-idle, total)
}

func memoryUsage(input []byte) (float64, bool) {
	var total, available uint64
	var hasAvailable bool
	for line := range bytes.SplitSeq(input, []byte{'\n'}) {
		key, rest, _ := bytes.Cut(line, []byte{':'})
		isTotal := bytes.Equal(key, []byte("MemTotal"))
		if !isTotal && !bytes.Equal(key, []byte("MemAvailable")) {
			continue
		}
		valueText, unit, _ := bytes.Cut(bytes.TrimSpace(rest), []byte{' '})
		if !bytes.Equal(bytes.TrimSpace(unit), []byte("kB")) {
			continue
		}
		value, err := strconv.ParseUint(string(valueText), 10, 64)
		if err != nil {
			continue
		}
		if isTotal {
			total = value
		} else {
			available, hasAvailable = value, true
		}
		if total != 0 && hasAvailable && available <= total {
			return usagePercent(total-available, total)
		}
	}
	return 0, false
}

func diskUsage(blocks, free, available uint64) (float64, bool) {
	if available > free || free > blocks {
		return 0, false
	}
	used := blocks - free
	return usagePercent(used, used+available)
}

func usagePercent(used, total uint64) (float64, bool) {
	if total == 0 {
		return 0, false
	}
	return float64(used) * 100 / float64(total), true
}

func readProc(path string, buf []byte) []byte {
	file, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer file.Close()
	n, _ := file.Read(buf)
	return buf[:n]
}

type resourceSampler struct {
	previous cpuTimes
	values   [3]float64
	snapshot client.ResourceSnapshot
}

func (s *resourceSampler) monitorSample() *client.ResourceSnapshot { return s.sample(true) }

// sample 的结果只供本次同步心跳编码，不在不同心跳间保留或补发。
func (s *resourceSampler) sample(enabled bool) *client.ResourceSnapshot {
	if !enabled {
		s.previous = cpuTimes{}
		return nil
	}
	var buf [4096]byte
	line, _, _ := bytes.Cut(readProc("/proc/stat", buf[:]), []byte{'\n'})
	current := cpuCounters(line)
	s.snapshot = client.ResourceSnapshot{}
	if value, ok := cpuUsage(s.previous, current); ok {
		s.values[0] = value
		s.snapshot.CPUPercent = &s.values[0]
	}
	s.previous = current
	if value, ok := memoryUsage(readProc("/proc/meminfo", buf[:])); ok {
		s.values[1] = value
		s.snapshot.MemoryPercent = &s.values[1]
	}
	var fs syscall.Statfs_t
	if syscall.Statfs("/", &fs) == nil {
		if value, ok := diskUsage(fs.Blocks, fs.Bfree, fs.Bavail); ok {
			s.values[2] = value
			s.snapshot.RootDiskPercent = &s.values[2]
		}
	}
	if s.snapshot == (client.ResourceSnapshot{}) {
		return nil
	}
	return &s.snapshot
}
