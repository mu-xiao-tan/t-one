package main

import (
	"fmt"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/sys/windows"
)

var inventoryProcessorCount = monitoringKernel32.NewProc("GetActiveProcessorCount")

func fillInventoryProfile(profile *client.InventoryProfile) {
	version := windows.RtlGetVersion()
	profile.OS = fmt.Sprintf("Windows %d.%d (build %d)", version.MajorVersion, version.MinorVersion, version.BuildNumber)
	if inventoryProcessorCount.Find() == nil {
		// ALL_PROCESSOR_GROUPS；仅用 Go 进程 CPU 数会漏掉其他处理器组。
		if count, _, _ := inventoryProcessorCount.Call(0xffff); count > 0 && count <= 2_147_483_647 {
			profile.CPU = int(count)
		}
	}
	var sampler resourceSampler
	profile.MemoryBytes = windowsMemory().total
	profile.SystemDiskBytes = sampler.systemDiskSpace().total
}
