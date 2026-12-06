package main

import (
	"bytes"
	"strconv"
	"strings"
	"syscall"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/sys/unix"
)

func fillInventoryProfile(profile *client.InventoryProfile) {
	profile.OS = "Linux"
	var info unix.Utsname
	if unix.Uname(&info) == nil {
		profile.Kernel = unix.ByteSliceToString(info.Release[:])
	}
	var buf [4096]byte
	for line := range bytes.Lines(readProc("/etc/os-release", buf[:])) {
		if value, ok := bytes.CutPrefix(bytes.TrimSpace(line), []byte("PRETTY_NAME=")); ok {
			name := string(value)
			if decoded, err := strconv.Unquote(name); err == nil {
				name = decoded
			}
			profile.OS = strings.Trim(name, "'\"")
			break
		}
	}
	for line := range bytes.Lines(readProc("/proc/meminfo", buf[:])) {
		value, ok := bytes.CutPrefix(line, []byte("MemTotal:"))
		if !ok {
			continue
		}
		kb, valid := bytes.CutSuffix(bytes.TrimSpace(value), []byte("kB"))
		if total, err := strconv.ParseUint(string(bytes.TrimSpace(kb)), 10, 64); valid && err == nil && total < 1<<43 {
			profile.MemoryBytes = total * 1024
		}
		break
	}
	var fs syscall.Statfs_t
	if syscall.Statfs("/", &fs) == nil {
		blockSize := fs.Frsize
		if blockSize <= 0 {
			blockSize = fs.Bsize
		}
		if blockSize > 0 && fs.Blocks <= (1<<53-1)/uint64(blockSize) {
			profile.SystemDiskBytes = fs.Blocks * uint64(blockSize)
		}
	}
}
