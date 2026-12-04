package main

import (
	"path/filepath"
	"testing"
	"time"

	"github.com/go-ole/go-ole"
	"github.com/go-ole/go-ole/oleutil"
	"golang.org/x/sys/windows"
)

func TestSchedulerRegistersAndReadsAgentTask(t *testing.T) {
	var token windows.Token
	if err := windows.OpenProcessToken(windows.CurrentProcess(), windows.TOKEN_QUERY, &token); err != nil {
		t.Fatal(err)
	}
	defer token.Close()
	if !token.IsElevated() {
		t.Skip("需要提升的 Windows 管理员会话")
	}
	system, err := windows.GetSystemDirectory()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(system, "whoami.exe")
	name := "T-One Agent test " + time.Now().UTC().Format("20060102T150405.000000000")
	err = withTaskFolder(func(folder *ole.IDispatch) error {
		missing, err := oleutil.CallMethod(folder, "GetTask", name)
		if missing != nil {
			missing.Clear()
		}
		if !updateTaskMissing(err) {
			t.Fatalf("未注册的任务没有返回文件不存在：%v", err)
		}
		// 此任务只用于验证原生注册与读取，触发时间晚于测试结束。
		definition := updateTaskDefinition(path, time.Now().Add(24*time.Hour))
		if err := callTaskMethod(folder, "RegisterTask", name, definition, taskCreate, systemSID, nil, taskLogonServiceAccount, nil); err != nil {
			return err
		}
		defer func() {
			if err := callTaskMethod(folder, "DeleteTask", name, int32(0)); err != nil {
				t.Error(err)
			}
		}()
		task, err := oleutil.CallMethod(folder, "GetTask", name)
		if task != nil {
			defer task.Clear()
		}
		if err != nil {
			return err
		}
		stored, err := oleutil.GetProperty(task.ToIDispatch(), "Xml")
		if stored != nil {
			defer stored.Clear()
		}
		if err != nil {
			return err
		}
		return validateUpdateTask(stored.ToString(), path)
	})
	if err != nil {
		t.Fatal(err)
	}
}
