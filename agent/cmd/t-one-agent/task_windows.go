package main

import (
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"runtime"
	"strings"
	"time"

	"github.com/go-ole/go-ole"
	"github.com/go-ole/go-ole/oleutil"
	"github.com/mu-xiao-tan/t-one/agent/internal/update"
)

const (
	updateTask = "T-One Agent Update"
	systemSID  = "S-1-5-18"

	taskCreate              = int32(2)
	taskLogonServiceAccount = int32(5)
	taskFileNotFound        = 0x80070002
)

// 直接连接 Task Scheduler 2.0，避免旧版 schtasks.exe 依赖本地化列资源。
func withTaskFolder(operation func(*ole.IDispatch) error) error {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if err := ole.CoInitializeEx(0, ole.COINIT_MULTITHREADED); err != nil {
		var status *ole.OleError
		if !errors.As(err, &status) || status.Code() != 1 { // S_FALSE 也需要配对反初始化。
			return fmt.Errorf("初始化任务计划程序 COM：%w", err)
		}
	}
	defer ole.CoUninitialize()
	object, err := oleutil.CreateObject("Schedule.Service")
	if err != nil {
		return fmt.Errorf("打开任务计划程序：%w", err)
	}
	defer object.Release()
	service, err := object.QueryInterface(ole.IID_IDispatch)
	if err != nil {
		return fmt.Errorf("打开任务计划程序接口：%w", err)
	}
	defer service.Release()
	if err := callTaskMethod(service, "Connect"); err != nil {
		return err
	}
	folder, err := oleutil.CallMethod(service, "GetFolder", `\`)
	if folder != nil {
		defer folder.Clear()
	}
	if err != nil {
		return fmt.Errorf("打开任务计划程序根目录：%w", err)
	}
	dispatch := folder.ToIDispatch()
	if dispatch == nil {
		return errors.New("任务计划程序未返回根目录接口")
	}
	return operation(dispatch)
}

func callTaskMethod(object *ole.IDispatch, name string, args ...any) error {
	result, err := oleutil.CallMethod(object, name, args...)
	if result != nil {
		result.Clear()
	}
	if err != nil {
		return fmt.Errorf("任务计划程序 %s：%w", name, err)
	}
	return nil
}

func updateTaskMissing(err error) bool {
	var status *ole.OleError
	if !errors.As(err, &status) {
		return false
	}
	if uint32(status.Code()) == taskFileNotFound {
		return true
	}
	var detail interface{ SCODE() uint32 }
	return uint32(status.Code()) == 0x80020009 && errors.As(status.SubError(), &detail) && detail.SCODE() == taskFileNotFound
}

func readUpdateTask(folder *ole.IDispatch) (string, bool, error) {
	value, err := oleutil.CallMethod(folder, "GetTask", updateTask)
	if value != nil {
		defer value.Clear()
	}
	if updateTaskMissing(err) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("查询自动更新任务：%w", err)
	}
	task := value.ToIDispatch()
	if task == nil {
		return "", false, errors.New("任务计划程序未返回自动更新任务接口")
	}
	definition, err := oleutil.GetProperty(task, "Xml")
	if definition != nil {
		defer definition.Clear()
	}
	if err != nil {
		return "", false, fmt.Errorf("读取自动更新任务定义：%w", err)
	}
	return definition.ToString(), true, nil
}

func validateUpdateTask(definition, path string) error {
	var config struct {
		XMLName    xml.Name `xml:"Task"`
		Principals []struct {
			User string `xml:"UserId"`
		} `xml:"Principals>Principal"`
		Actions struct {
			Items []struct {
				XMLName   xml.Name
				Command   string `xml:"Command"`
				Arguments string `xml:"Arguments"`
			} `xml:",any"`
		} `xml:"Actions"`
	}
	d := xml.NewDecoder(strings.NewReader(definition))
	// COM 的 BSTR 已转换为 UTF-8，XML 声明仍可能为 UTF-16。
	d.CharsetReader = func(charset string, input io.Reader) (io.Reader, error) {
		if strings.EqualFold(charset, "utf-16") || strings.EqualFold(charset, "utf-16le") {
			return input, nil
		}
		return nil, errors.New("任务定义字符编码不受支持")
	}
	if err := d.Decode(&config); err != nil {
		return fmt.Errorf("无法读取计划任务定义：%w", err)
	}
	actions := config.Actions.Items
	if len(actions) != 1 || actions[0].XMLName.Local != "Exec" || len(config.Principals) != 1 || config.Principals[0].User != systemSID ||
		!strings.EqualFold(strings.Trim(actions[0].Command, `"`), path) || actions[0].Arguments != "_auto-update" {
		return errors.New("拒绝操作不属于 T-One Agent 的同名计划任务")
	}
	return nil
}

func updateTaskDefinition(path string, start time.Time) string {
	var command strings.Builder
	xml.EscapeText(&command, []byte(path))
	// Task Scheduler 2.0 的 1.2 定义兼容 Server 2008 R2；省略重复时长表示持续运行。
	return `<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
<Triggers><TimeTrigger><Repetition><Interval>PT1M</Interval></Repetition><StartBoundary>` + start.Format(time.RFC3339) + `</StartBoundary></TimeTrigger></Triggers>
<Principals><Principal id="Agent"><UserId>` + systemSID + `</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
<Settings><MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy><DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries><StopIfGoingOnBatteries>false</StopIfGoingOnBatteries><ExecutionTimeLimit>PT10M</ExecutionTimeLimit></Settings>
<Actions Context="Agent"><Exec><Command>` + command.String() + `</Command><Arguments>_auto-update</Arguments></Exec></Actions>
</Task>`
}

// 返回任务是否为本次新建，以便继续启动先前只注册、没有完成安装的服务。
func (app application) ensureUpdateTask() (bool, error) {
	path, err := update.WindowsUpdater(app.paths.root)
	if err != nil {
		return false, err
	}
	created := false
	err = withTaskFolder(func(folder *ole.IDispatch) error {
		definition, exists, err := readUpdateTask(folder)
		if err != nil {
			return err
		}
		if exists {
			return validateUpdateTask(definition, path)
		}
		definition = updateTaskDefinition(path, time.Now().Add(time.Minute))
		// TASK_CREATE 不覆盖同名任务；SYSTEM 不用存储密码。
		if err := callTaskMethod(folder, "RegisterTask", updateTask, definition, taskCreate, systemSID, nil, taskLogonServiceAccount, nil); err != nil {
			return err
		}
		created = true
		return nil
	})
	return created, err
}

func (app application) removeUpdateTask() error {
	return withTaskFolder(func(folder *ole.IDispatch) error {
		definition, exists, err := readUpdateTask(folder)
		if err != nil || !exists {
			return err
		}
		path, err := update.WindowsUpdater(app.paths.root)
		if err != nil {
			return err
		}
		if err := validateUpdateTask(definition, path); err != nil {
			return err
		}
		return callTaskMethod(folder, "DeleteTask", updateTask, int32(0))
	})
}
