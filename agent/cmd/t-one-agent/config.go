package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"golang.org/x/term"
)

type paths struct {
	root, settings, runtime, state, units string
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
	PreviewUpdates  bool   `json:"previewUpdates,omitempty"`
}

func validInterval(value int) bool { return value >= 5 && value <= 3600 }

func readJSON[T any](filename string) (T, error) {
	return readJSONWith[T](filename, openJSON)
}

func readJSONWith[T any](filename string, open func(string) (*os.File, error)) (T, error) {
	var value T
	file, err := open(filename)
	if err != nil {
		return value, err
	}
	defer file.Close()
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
	file, err := createJSONTemp(filepath.Dir(filename), gid, mode)
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := json.NewEncoder(file).Encode(value); err != nil {
		return err
	}
	if err := file.Sync(); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return replaceJSON(file.Name(), filename, gid)
}

func (p paths) loadLocal() (settings, error) {
	value, err := readJSONWith[settings](p.local(), openSettingsFile)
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
	value, err := readJSONWith[identity](p.identity(), openSettingsFile)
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

const loginUsage = "用法：t-one-agent login --server <HTTPS 地址> [--token <一次性接入 Token>]"

func enrollmentToken(input string) string {
	token := strings.TrimSpace(input)
	// 部分终端会在整段粘贴前后加标记；只移除成对的外层标记。
	if body, ok := strings.CutPrefix(token, "\x1b[200~"); ok {
		if body, ok := strings.CutSuffix(body, "\x1b[201~"); ok {
			token = strings.TrimSpace(body)
		}
	}
	// 对齐看板的一次性邀请格式，不接受已绑定设备的长期凭据。
	if len(token) != 47 || !strings.HasPrefix(token, "tai_") {
		return ""
	}
	for i := 4; i < len(token); i++ {
		c := token[i]
		if !(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '-' || c == '_') {
			return ""
		}
	}
	return token
}

func (app application) login(ctx context.Context, args []string) error {
	flags := flag.NewFlagSet("login", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	url := flags.String("server", "", "天王看板应用根地址")
	var token string
	provided := false
	flags.Func("token", "一次性设备接入 Token", func(value string) error {
		token, provided = value, true
		return nil
	})
	if flags.Parse(args) != nil || flags.NArg() != 0 || *url == "" {
		return errors.New(loginUsage)
	}
	server, err := client.ServerURL(*url)
	if err != nil {
		return err
	}
	if err := adminRequired(); err != nil {
		return err
	}
	if !provided {
		if term.IsTerminal(int(app.readInput.Fd())) {
			fmt.Fprint(app.diagnostics, "请粘贴一次性设备接入 Token 并按回车（不回显）：")
			input, e := term.ReadPassword(int(app.readInput.Fd()))
			fmt.Fprintln(app.diagnostics)
			token, err = string(input), e
		} else {
			const maxInput = 258
			token, err = bufio.NewReader(io.LimitReader(app.readInput, maxInput+1)).ReadString('\n')
			if errors.Is(err, io.EOF) {
				err = nil
			}
			if len(token) > maxInput {
				token = ""
			}
		}
	}
	token = enrollmentToken(token)
	if err != nil || token == "" {
		return errors.New("接入 Token 格式无效，请从天王看板的服务器详情复制一次性接入 Token（tai_ 开头）")
	}
	gid, err := configureDir(app.paths.settings)
	if err != nil {
		return err
	}
	credential, err := app.transport.Enroll(ctx, server, token)
	if err != nil {
		var rejection *client.HTTPError
		if errors.As(err, &rejection) && rejection.Status == http.StatusUnauthorized {
			return errors.New("看板拒绝接入 Token：可能已过期、已使用或不属于此看板，请重新生成一次性邀请")
		}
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
