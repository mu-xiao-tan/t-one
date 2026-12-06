package main

import (
	"bufio"
	"bytes"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func hostLoad() *client.HostLoad {
	var buf [256]byte
	fields := bytes.Fields(readProc("/proc/loadavg", buf[:]))
	if len(fields) < 3 {
		return nil
	}
	var load [3]float64
	for i := range load {
		value, err := strconv.ParseFloat(string(fields[i]), 64)
		if err != nil || !validHostLoad(value) {
			return nil
		}
		load[i] = value
	}
	return &client.HostLoad{One: load[0], Five: load[1], Fifteen: load[2]}
}

var unescapeMountField = strings.NewReplacer(`\040`, " ", `\011`, "\t", `\012`, "\n", `\134`, `\`)

func hostVolumes() []client.HostVolume {
	volumes := make([]client.HostVolume, 0, client.HostTelemetryDimensions)
	file, err := os.Open("/proc/self/mountinfo")
	if err == nil {
		defer file.Close()
		scanner := bufio.NewScanner(file)
		seen := make(map[string]int)
		var rootSeen bool
		for scanner.Scan() {
			fields := strings.Fields(scanner.Text())
			if len(fields) < 10 {
				continue
			}
			path := unescapeMountField.Replace(fields[4])
			separator := 6
			for separator < len(fields)-3 && fields[separator] != "-" {
				separator++
			}
			if fields[separator] != "-" || separator+3 >= len(fields) {
				continue
			}
			device, source := fields[2], fields[separator+2]
			// 只采集本机块设备和根挂载点，不触碰远程或自动挂载文件系统。
			if path != "/" && !strings.HasPrefix(source, "/dev/") {
				continue
			}
			key := device + ":" + source
			index, exists := seen[key]
			limit := client.HostTelemetryDimensions
			if !rootSeen {
				limit--
			}
			if path != "/" && (exists || len(volumes) >= limit) {
				continue
			}
			if volume, ok := linuxVolume(key, path); ok {
				rootSeen = rootSeen || path == "/"
				if exists {
					volumes[index] = volume // 根挂载点优先于同一个文件系统的其他入口。
				} else {
					seen[key] = len(volumes)
					volumes = append(volumes, volume)
				}
				if len(volumes) == client.HostTelemetryDimensions {
					break
				}
			}
		}
	}
	return volumes
}

func linuxVolume(key, path string) (client.HostVolume, bool) {
	var stat syscall.Statfs_t
	if syscall.Statfs(path, &stat) != nil {
		return client.HostVolume{}, false
	}
	blockSize := uint64(stat.Frsize)
	if blockSize == 0 {
		blockSize = uint64(stat.Bsize)
	}
	if blockSize == 0 || stat.Blocks > maxTelemetryInteger/blockSize || stat.Bfree > stat.Blocks {
		return client.HostVolume{}, false
	}
	return telemetryCapacity(telemetryDimension(key, path), stat.Blocks*blockSize, stat.Bfree*blockSize)
}

func hostInterfaces() []interfaceReading {
	interfaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	rows := make([]interfaceReading, 0, min(client.HostTelemetryDimensions, len(interfaces)))
	for _, nic := range interfaces {
		if nic.Flags&net.FlagLoopback != 0 || strings.ContainsAny(nic.Name, "/\x00") {
			continue
		}
		base := "/sys/class/net/" + nic.Name
		rx, rxOK := readTelemetryUint(base + "/statistics/rx_bytes")
		tx, txOK := readTelemetryUint(base + "/statistics/tx_bytes")
		if !rxOK && !txOK {
			continue
		}
		var link uint64
		if nic.Flags&net.FlagRunning != 0 {
			if speed, ok := readTelemetryUint(base + "/speed"); ok && speed <= maxTelemetryInteger/1_000_000 {
				link = speed * 1_000_000
			}
		}
		rows = append(rows, interfaceReading{
			HostDimension:     telemetryDimension(strconv.Itoa(nic.Index)+":"+nic.Name+":"+nic.HardwareAddr.String(), nic.Name),
			telemetryCounters: telemetryCounters{rx, tx, rxOK, txOK}, rxLink: link, txLink: link,
		})
		if len(rows) == client.HostTelemetryDimensions {
			break
		}
	}
	return rows
}

func readTelemetryUint(path string) (uint64, bool) {
	var buf [64]byte
	value, err := strconv.ParseUint(string(bytes.TrimSpace(readProc(path, buf[:]))), 10, 64)
	return value, err == nil
}

func hostDiskCounters() []diskReading {
	file, err := os.Open("/proc/diskstats")
	if err != nil {
		return nil
	}
	defer file.Close()
	var rows []diskReading
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		fields := bytes.Fields(scanner.Bytes())
		if len(fields) < 10 {
			continue
		}
		name := string(fields[2])
		if strings.HasPrefix(name, "loop") || strings.HasPrefix(name, "ram") || strings.ContainsAny(name, "/\x00") {
			continue
		}
		// /sys/block 只列整盘及逻辑块设备，避免把分区和同一盘重复显示为独立磁盘。
		if _, err := os.Stat("/sys/block/" + name); err != nil {
			continue
		}
		read, readErr := strconv.ParseUint(string(fields[5]), 10, 64)
		write, writeErr := strconv.ParseUint(string(fields[9]), 10, 64)
		device := string(fields[0]) + ":" + string(fields[1])
		// diskstats 的扇区计数单位固定为 512 字节，不等同于设备的逻辑扇区大小。
		rows = append(rows, diskReading{
			HostDimension:     telemetryDimension(device+":"+name, name),
			telemetryCounters: telemetryCounters{read * 512, write * 512, readErr == nil && read <= ^uint64(0)/512, writeErr == nil && write <= ^uint64(0)/512},
		})
		if len(rows) == client.HostTelemetryDimensions {
			break
		}
	}
	return rows
}
