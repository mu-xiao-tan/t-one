package main

import (
	"cmp"
	"slices"
	"strconv"
	"unsafe"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/sys/windows"
)

func hostLoad() *client.HostLoad { return nil } // Windows 没有与 Linux 等价的负载均值。

func hostVolumes() []client.HostVolume {
	var name, paths [1024]uint16
	handle, err := windows.FindFirstVolume(&name[0], uint32(len(name)))
	if err != nil {
		return nil
	}
	defer windows.FindVolumeClose(handle)
	volumes := make([]client.HostVolume, 0, client.HostTelemetryDimensions)
	for range 256 {
		if windows.GetDriveType(&name[0]) == windows.DRIVE_FIXED {
			var total, free uint64
			if windows.GetDiskFreeSpaceEx(&name[0], nil, &total, &free) == nil {
				key := windows.UTF16ToString(name[:])
				label := key
				var pathLength uint32
				if windows.GetVolumePathNamesForVolumeName(&name[0], &paths[0], uint32(len(paths)), &pathLength) == nil && paths[0] != 0 {
					label = windows.UTF16ToString(paths[:])
				}
				if volume, ok := telemetryCapacity(telemetryDimension(key, label), total, free); ok {
					volumes = append(volumes, volume)
				}
			}
		}
		if len(volumes) == client.HostTelemetryDimensions || windows.FindNextVolume(handle, &name[0], uint32(len(name))) != nil {
			break
		}
	}
	slices.SortFunc(volumes, func(a, b client.HostVolume) int { return cmp.Compare(a.Name, b.Name) })
	return volumes
}

var (
	telemetryIPHelper = windows.NewLazySystemDLL("iphlpapi.dll")
	getIfTable2       = telemetryIPHelper.NewProc("GetIfTable2")
	freeMibTable      = telemetryIPHelper.NewProc("FreeMibTable")
)

type interfaceTable2 struct {
	count uint32
	first windows.MibIfRow2
}

func hostInterfaces() []interfaceReading {
	// GetIfTable2 和 FreeMibTable 从 Windows Vista / Server 2008 起可用。
	if getIfTable2.Find() != nil || freeMibTable.Find() != nil {
		return nil
	}
	var table *interfaceTable2
	status, _, _ := getIfTable2.Call(uintptr(unsafe.Pointer(&table)))
	if status != 0 || table == nil {
		return nil
	}
	defer freeMibTable.Call(uintptr(unsafe.Pointer(table)))
	entries := unsafe.Slice(&table.first, min(table.count, 1024))
	rows := make([]interfaceReading, 0, min(client.HostTelemetryDimensions, len(entries)))
	for i := range entries {
		nic := &entries[i]
		if nic.Type == windows.IF_TYPE_SOFTWARE_LOOPBACK || nic.InterfaceLuid == 0 {
			continue
		}
		name := windows.UTF16ToString(nic.Alias[:])
		if name == "" {
			name = windows.UTF16ToString(nic.Description[:])
		}
		if name == "" {
			name = strconv.FormatUint(uint64(nic.InterfaceIndex), 10)
		}
		row := interfaceReading{
			HostDimension:     telemetryDimension(nic.InterfaceGuid.String()+":"+strconv.FormatUint(nic.InterfaceLuid, 10), name),
			telemetryCounters: telemetryCounters{nic.InOctets, nic.OutOctets, true, true},
		}
		if nic.OperStatus == windows.IfOperStatusUp {
			row.rxLink, row.txLink = nic.ReceiveLinkSpeed, nic.TransmitLinkSpeed
		}
		rows = append(rows, row)
		if len(rows) == client.HostTelemetryDimensions {
			break
		}
	}
	return rows
}
