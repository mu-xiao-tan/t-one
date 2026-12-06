package main

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const (
	maxProcEntries = 65536
	maxSafeRSS     = (1 << 53) - 1
)

type processCounter struct{ start, ticks uint64 }

type processReading struct {
	processCounter
	name  []byte
	state byte
	rss   uint64
}

func parseProcessStat(line []byte, pid int, pageSize uint64) (reading processReading, ok bool) {
	if pageSize == 0 {
		return reading, false
	}
	open, close := bytes.IndexByte(line, '('), bytes.LastIndexByte(line, ')')
	if open < 2 || close <= open || close+2 >= len(line) || line[open-1] != ' ' || line[close+1] != ' ' {
		return reading, false
	}
	actual, err := strconv.Atoi(string(line[:open-1]))
	if err != nil || actual != pid {
		return reading, false
	}
	reading.name = line[open+1 : close]
	var user, system uint64
	index := 3
	for field := range bytes.FieldsSeq(line[close+2:]) {
		switch index {
		case 3:
			if len(field) != 1 {
				return reading, false
			}
			reading.state = field[0]
		case 14:
			user, err = strconv.ParseUint(string(field), 10, 64)
		case 15:
			system, err = strconv.ParseUint(string(field), 10, 64)
		case 22:
			reading.start, err = strconv.ParseUint(string(field), 10, 64)
		case 24:
			var pages int64
			pages, err = strconv.ParseInt(string(field), 10, 64)
			if err != nil || pages < 0 || uint64(pages) > maxSafeRSS/pageSize || user > ^uint64(0)-system {
				return reading, false
			}
			reading.rss = uint64(pages) * pageSize
			reading.ticks = user + system
			return reading, true
		}
		if err != nil {
			return reading, false
		}
		index++
	}
	return reading, false
}

// A restricted procfs can omit unreadable PIDs entirely, not just deny stat reads.
func procMountVisible(filename, mount string) bool {
	file, err := os.Open(filename)
	if err != nil {
		return false
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	visible := false
	for scanner.Scan() {
		fields := strings.Fields(scanner.Text())
		if len(fields) < 10 || fields[4] != mount {
			continue
		}
		for i := 6; i+3 < len(fields); i++ {
			if fields[i] == "-" {
				visible = fields[3] == "/" && fields[i+1] == "proc"
				for option := range strings.SplitSeq(fields[i+3], ",") {
					if value, ok := strings.CutPrefix(option, "hidepid="); ok && value != "0" && value != "off" {
						visible = false
					}
				}
				if !visible {
					return false
				}
				break
			}
		}
	}
	return visible && scanner.Err() == nil
}

type processScanner struct {
	previous, spare map[int]processCounter
	previousTotal   uint64
}

type rankedProcess struct {
	pid  int
	name string
	rss  uint64
	cpu  float64
	rate bool
}

type processRanks struct {
	cpu, memory [client.MonitoringTopSize]rankedProcess
}

func rankProcess(rows *[client.MonitoringTopSize]rankedProcess, pid int, reading processReading, cpu float64, rate, sortCPU bool) {
	for i, row := range rows {
		before := row.pid == 0
		if sortCPU {
			before = before || cpu > row.cpu || cpu == row.cpu && pid < row.pid
		} else {
			before = before || reading.rss > row.rss || reading.rss == row.rss && pid < row.pid
		}
		if before {
			copy(rows[i+1:], rows[i:len(rows)-1])
			rows[i] = rankedProcess{pid, string(reading.name), reading.rss, cpu, rate}
			return
		}
	}
}

func processRankRows(rows [client.MonitoringTopSize]rankedProcess) []client.MonitoringProcess {
	result := make([]client.MonitoringProcess, 0, len(rows))
	for _, row := range rows {
		if row.pid == 0 {
			break
		}
		var cpu *float64
		if row.rate {
			value := row.cpu
			cpu = &value
		}
		result = append(result, client.MonitoringProcess{PID: row.pid, Name: row.name, RSSBytes: row.rss, CPUPercent: cpu})
	}
	return result
}

func (s *processScanner) scan(ctx context.Context, root string, names []string) client.MonitoringProcesses {
	return s.scanResources(ctx, root, names, nil)
}

func (s *processScanner) scanResources(ctx context.Context, root string, names []string, history *processResources) client.MonitoringProcesses {
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	var buf [4096]byte
	line, _, _ := bytes.Cut(readProc(filepath.Join(root, "stat"), buf[:]), []byte{'\n'})
	total := cpuCounters(line).total
	var delta uint64
	if s.previousTotal != 0 && total > s.previousTotal {
		delta = total - s.previousTotal
	}
	if s.spare == nil {
		s.spare = make(map[int]processCounter)
	}
	clear(s.spare)
	var ranks processRanks
	var found [16]bool
	complete := procMountVisible(filepath.Join(root, "self/mountinfo"), root)
	dir, err := os.Open(root)
	if err != nil {
		complete = false
	} else {
		defer dir.Close()
		pageSize := uint64(os.Getpagesize())
		for count := 0; ; {
			if ctx.Err() != nil || count >= maxProcEntries {
				complete = false
				break
			}
			entries, err := dir.Readdirnames(128)
			for _, name := range entries {
				count++
				if name[0] < '1' || name[0] > '9' {
					continue
				}
				pid, err := strconv.Atoi(name)
				if err != nil || pid < 1 || pid > 1<<31-1 {
					continue
				}
				stat, err := os.Open(filepath.Join(root, name, "stat"))
				if err != nil {
					if !errors.Is(err, os.ErrNotExist) {
						complete = false
					}
					continue
				}
				n, readErr := stat.Read(buf[:])
				stat.Close()
				if readErr != nil || n == 0 || n == len(buf) {
					if !errors.Is(readErr, os.ErrNotExist) {
						complete = false
					}
					continue
				}
				reading, ok := parseProcessStat(buf[:n], pid, pageSize)
				if !ok {
					complete = false
					continue
				}
				if reading.state == 'Z' || reading.state == 'X' || reading.state == 'x' {
					continue
				}
				for i, name := range names {
					if string(reading.name) == name {
						found[i] = true
						break
					}
				}
				rank := history == nil && client.ValidProcessName(string(reading.name))
				if !rank && history == nil {
					continue
				}
				s.spare[pid] = reading.processCounter
				var cpu float64
				prev, exists := s.previous[pid]
				rate := delta != 0 && exists && reading.start == prev.start && reading.ticks >= prev.ticks
				if rate {
					cpu = min(100, 100*float64(reading.ticks-prev.ticks)/float64(delta))
					if rank {
						rankProcess(&ranks.cpu, pid, reading, cpu, true, true)
					}
				}
				if history != nil {
					history.observe(string(reading.name), cpu, rate, reading.rss, true)
				} else if rank {
					rankProcess(&ranks.memory, pid, reading, cpu, rate, false)
				}
			}
			if err != nil {
				complete = complete && errors.Is(err, io.EOF)
				break
			}
		}
	}
	s.previous, s.spare, s.previousTotal = s.spare, s.previous, total
	if history != nil {
		history.complete = complete && ctx.Err() == nil
		return client.MonitoringProcesses{}
	}
	tracked := make([]client.MonitoringTrackedProcess, len(names))
	for i, name := range names {
		state := "unknown"
		if found[i] {
			state = "running"
		} else if complete {
			state = "stopped"
		}
		tracked[i] = client.MonitoringTrackedProcess{Name: name, State: state}
	}
	return client.MonitoringProcesses{Complete: complete, CPU: processRankRows(ranks.cpu), Memory: processRankRows(ranks.memory), Tracked: tracked}
}
