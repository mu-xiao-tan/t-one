package main

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"testing"
)

func TestAgentCheckLinuxReadsExecutableBasenameAndMarksHiddenProcIncomplete(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{"self", "51"} {
		if err := os.Mkdir(filepath.Join(root, dir), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink("/opt/services/worker-service (deleted)", filepath.Join(root, "51", "exe")); err != nil {
		t.Fatal(err)
	}
	mountInfo := filepath.Join(root, "self", "mountinfo")
	mount := func(option string) {
		t.Helper()
		line := fmt.Sprintf("32 31 0:5 / %s rw - proc proc rw,%s\n", root, option)
		if err := os.WriteFile(mountInfo, []byte(line), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	mount("hidepid=0")
	stat := "51 (custom-comm) S 0 0 0 0 0 0 0 0 0 0 2 0 0 0 0 0 1 0 7 0 3 0\n"
	if err := os.WriteFile(filepath.Join(root, "51", "stat"), []byte(stat), 0o600); err != nil {
		t.Fatal(err)
	}
	if found, complete := linuxProcessPresence(context.Background(), root, "custom-comm", true); !found || !complete {
		t.Fatalf("未保留旧监测的 comm 匹配：found=%t complete=%t", found, complete)
	}
	if found, complete := linuxExecutablePresence(context.Background(), root, "custom-comm"); found || !complete {
		t.Fatalf("可执行文件检查不应匹配 comm：found=%t complete=%t", found, complete)
	}
	if found, complete := linuxExecutablePresence(context.Background(), root, "worker-service"); !found || !complete {
		t.Fatalf("真实 basename 未识别：found=%t complete=%t", found, complete)
	}
	if found, complete := linuxExecutablePresence(context.Background(), root, "worker"); found || !complete {
		t.Fatalf("前缀不应匹配：found=%t complete=%t", found, complete)
	}
	mount("hidepid=2")
	if found, complete := linuxExecutablePresence(context.Background(), root, "other-service"); found || complete {
		t.Fatalf("受限枚举不能证明目标不存在：found=%t complete=%t", found, complete)
	}
	if found, complete := linuxExecutablePresence(context.Background(), root, "worker-service"); !found || complete {
		t.Fatalf("受限枚举仍可正向识别可见的可执行文件：found=%t complete=%t", found, complete)
	}
}
