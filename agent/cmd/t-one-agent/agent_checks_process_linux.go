package main

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

type checkProcessScanner struct{}

func (checkProcessScanner) present(ctx context.Context, name string) (found, complete bool) {
	return linuxExecutablePresence(ctx, "/proc", name)
}

func linuxExecutablePresence(ctx context.Context, root, name string) (found, complete bool) {
	complete = procMountVisible(filepath.Join(root, "self/mountinfo"), root)
	dir, err := os.Open(root)
	if err != nil {
		return false, false
	}
	defer dir.Close()
	var buf [4096]byte
	pageSize := uint64(os.Getpagesize())
	for count := 0; count < maxProcEntries && ctx.Err() == nil; {
		entries, readErr := dir.Readdirnames(128)
		for _, entry := range entries {
			count++
			if ctx.Err() != nil || count > maxProcEntries {
				return found, false
			}
			if entry[0] < '1' || entry[0] > '9' {
				continue
			}
			pid, err := strconv.Atoi(entry)
			if err != nil || pid < 1 || pid > 1<<31-1 {
				continue
			}
			proc := filepath.Join(root, entry)
			// Linux 的 comm 可修改且会截断；比较实际可执行文件的 basename，不读取命令行。
			exe, err := os.Readlink(filepath.Join(proc, "exe"))
			if err == nil {
				if filepath.Base(strings.TrimSuffix(exe, " (deleted)")) == name {
					return true, complete
				}
				continue
			}
			if errors.Is(err, os.ErrNotExist) {
				// 内核线程、已退出或僵尸进程没有可执行文件，不因此把完整采集误判为失败。
				stat, err := os.Open(filepath.Join(proc, "stat"))
				if errors.Is(err, os.ErrNotExist) {
					continue
				}
				if err == nil {
					n, err := stat.Read(buf[:])
					stat.Close()
					if err == nil && n < len(buf) {
						reading, ok := parseProcessStat(buf[:n], pid, pageSize)
						if ok && (reading.state == 'Z' || reading.state == 'X' || reading.state == 'x' || linuxKernelThread(buf[:n])) {
							continue
						}
					}
				}
			}
			complete = false
		}
		if readErr != nil {
			return found, complete && errors.Is(readErr, io.EOF)
		}
	}
	return found, false
}

func linuxKernelThread(stat []byte) bool {
	// Linux /proc/pid/stat 第 9 列为 flags；PF_KTHREAD 不拥有用户态可执行文件。
	const kernelFlag = 0x00200000
	start := bytes.LastIndexByte(stat, ')')
	fields := bytes.FieldsSeq(stat[start+1:])
	index := 3
	for field := range fields {
		if index == 9 {
			flags, err := strconv.ParseUint(string(field), 10, 32)
			return err == nil && flags&kernelFlag != 0
		}
		index++
	}
	return false
}
