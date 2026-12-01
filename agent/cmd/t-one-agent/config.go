package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/user"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/term"
)

const serviceAccount = "t-one-agent"

type paths struct {
	root, settings, runtime, state, units string
}

func systemPaths() paths {
	return paths{"/opt/t-one-agent", "/etc/t-one-agent", "/run/t-one-agent", "/var/lib/t-one-agent", "/etc/systemd/system"}
}

func (p paths) local() string        { return filepath.Join(p.settings, "config.json") }
func (p paths) identity() string     { return filepath.Join(p.settings, "identity.json") }
func (p paths) runtimeState() string { return filepath.Join(p.runtime, "state.json") }

type identity struct {
	Server     string `json:"server"`
	Credential string `json:"credential"`
}

type settings struct {
	IntervalSeconds int `json:"intervalSeconds"`
}

type runningState struct {
	Version         string `json:"version"`
	PID             int    `json:"pid"`
	Revision        int    `json:"revision"`
	IntervalSeconds int    `json:"intervalSeconds"`
	Source          string `json:"source"`
}

func validInterval(value int) bool { return value >= 5 && value <= 3600 }

func readJSON[T any](filename string) (T, error) {
	var value T
	file, err := os.OpenFile(filename, os.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK, 0)
	if err != nil {
		return value, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return value, err
	}
	if !info.Mode().IsRegular() {
		return value, errors.New("配置或状态必须是普通文件")
	}
	data, err := io.ReadAll(io.LimitReader(file, 16<<10+1))
	if err != nil {
		return value, err
	}
	if len(data) > 16<<10 {
		return value, errors.New("配置或状态文件过大")
	}
	d := json.NewDecoder(strings.NewReader(string(data)))
	d.DisallowUnknownFields()
	if err := d.Decode(&value); err != nil {
		return value, errors.New("配置或状态文件无效")
	}
	if d.Decode(new(any)) != io.EOF {
		return value, errors.New("配置或状态文件有多余内容")
	}
	return value, nil
}

func writeJSON(filename string, value any, gid int, mode os.FileMode) error {
	dir := filepath.Dir(filename)
	file, err := os.CreateTemp(dir, ".agent-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if gid >= 0 {
		if err := file.Chown(0, gid); err != nil {
			return err
		}
	}
	if err := file.Chmod(mode); err != nil {
		return err
	}
	if err := json.NewEncoder(file).Encode(value); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	if err := os.Rename(file.Name(), filename); err != nil {
		return err
	}
	parent, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer parent.Close()
	return parent.Sync()
}

func (p paths) loadLocal() (settings, error) {
	value, err := readJSON[settings](p.local())
	if errors.Is(err, os.ErrNotExist) {
		return settings{30}, nil
	}
	if err != nil {
		return settings{}, err
	}
	if !validInterval(value.IntervalSeconds) {
		return settings{}, errors.New("心跳间隔必须在 5 至 3600 秒之间")
	}
	return value, nil
}

func (p paths) loadIdentity() (identity, error) {
	value, err := readJSON[identity](p.identity())
	if errors.Is(err, os.ErrNotExist) {
		return identity{}, errors.New("设备未登录，请先运行 t-one-agent login")
	}
	if err != nil {
		return identity{}, err
	}
	if normalized, err := client.ServerURL(value.Server); err != nil || normalized != value.Server || len(value.Credential) < 32 || strings.ContainsAny(value.Credential, "\r\n\t ") {
		return identity{}, errors.New("设备身份文件无效")
	}
	return value, nil
}

func adminRequired() error {
	if os.Geteuid() != 0 {
		return errors.New("此操作需要本机管理员权限")
	}
	return nil
}

func configureDir(dir string) (int, error) {
	gid := 0 // 登录可以先于服务安装；安装后将文件交给实际服务组。
	group, err := user.LookupGroup(serviceAccount)
	if err == nil {
		gid, err = strconv.Atoi(group.Gid)
		if err != nil {
			return 0, err
		}
	} else {
		var unknown user.UnknownGroupError
		if !errors.As(err, &unknown) {
			return 0, err
		}
	}
	if err := os.MkdirAll(dir, 0750); err != nil {
		return 0, err
	}
	info, err := os.Lstat(dir)
	if err != nil {
		return 0, err
	}
	if !info.IsDir() {
		return 0, errors.New("系统配置目录不是普通目录")
	}
	if err := os.Chown(dir, 0, gid); err != nil {
		return 0, err
	}
	if err := os.Chmod(dir, 0750); err != nil {
		return 0, err
	}
	return gid, nil
}

func (app application) login(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("login", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	url := flags.String("server", "", "天王看板应用根地址")
	if flags.Parse(args) != nil || flags.NArg() != 0 || *url == "" {
		return errors.New("用法：t-one-agent login --server <HTTPS 地址>")
	}
	server, err := client.ServerURL(*url)
	if err != nil {
		return err
	}
	if err := adminRequired(); err != nil {
		return err
	}
	gid, err := configureDir(app.paths.settings)
	if err != nil {
		return err
	}
	var token string
	if term.IsTerminal(int(app.readInput.Fd())) {
		fmt.Fprint(app.diagnostics, "设备接入 Token：")
		input, e := term.ReadPassword(int(app.readInput.Fd()))
		fmt.Fprintln(app.diagnostics)
		token, err = string(input), e
	} else {
		token, err = bufio.NewReaderSize(io.LimitReader(app.readInput, 258), 1024).ReadString('\n')
		if errors.Is(err, io.EOF) {
			err = nil
		}
	}
	token = strings.TrimSpace(token)
	if err != nil || len(token) < 24 || len(token) > 256 || strings.ContainsAny(token, "\r\n\t ") {
		return errors.New("未读到有效的一次性接入 Token")
	}
	credential, err := app.transport.Enroll(ctx, server, token)
	if err != nil {
		return err
	}
	if err := writeJSON(app.paths.identity(), identity{server, credential}, gid, 0640); err != nil {
		return fmt.Errorf("设备已接入，但保存本机凭据失败；请从看板撤销后重试：%w", err)
	}
	fmt.Fprintln(app.out, "设备已接入；已运行的服务请重新启动以采用新身份。")
	return nil
}

func (app application) config(args []string) error {
	if len(args) == 0 {
		return errors.New("用法：t-one-agent config show|validate|set")
	}
	switch args[0] {
	case "show", "validate":
		if len(args) != 1 {
			break
		}
		local, err := app.paths.loadLocal()
		if err != nil {
			return err
		}
		if args[0] == "validate" {
			fmt.Fprintln(app.out, "本机配置有效")
			return nil
		}
		identity, _ := app.paths.loadIdentity()
		current, err := readJSON[runningState](app.paths.runtimeState())
		if err != nil || !isProcessRunning(current.PID) {
			current = runningState{IntervalSeconds: local.IntervalSeconds, Source: "local"}
		}
		return json.NewEncoder(app.out).Encode(struct {
			Server            string `json:"server,omitempty"`
			LocalInterval     int    `json:"localIntervalSeconds"`
			EffectiveInterval int    `json:"effectiveIntervalSeconds"`
			Source            string `json:"source"`
			Revision          int    `json:"revision"`
		}{identity.Server, local.IntervalSeconds, current.IntervalSeconds, current.Source, current.Revision})
	case "set":
		if len(args) != 3 || args[1] != "intervalSeconds" {
			break
		}
		n, err := strconv.Atoi(args[2])
		if err != nil || !validInterval(n) {
			return errors.New("心跳间隔必须在 5 至 3600 秒之间")
		}
		if err := adminRequired(); err != nil {
			return err
		}
		gid, err := configureDir(app.paths.settings)
		if err != nil {
			return err
		}
		if err := writeJSON(app.paths.local(), settings{n}, gid, 0640); err != nil {
			return err
		}
		fmt.Fprintln(app.out, "本机心跳间隔已保存；后台覆盖存在时仍优先采用后台值。")
		return nil
	}
	return errors.New("用法：t-one-agent config show|validate|set intervalSeconds <5–3600>")
}

func timeout(ctx context.Context) (context.Context, context.CancelFunc) {
	return context.WithTimeout(ctx, 15*time.Second)
}
