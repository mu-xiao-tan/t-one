package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"os/signal"
	"runtime"
	"syscall"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

var version = "0.0.0"
var build = "standard"
var releaseKey string
var previewReleaseURL string // set only by the preview release build

const help = `用法：t-one-agent <命令>

  help                         显示帮助
  version                      显示版本与目标平台
  login --server <HTTPS 地址> [--token <一次性接入 Token>]
                               不传 --token 时，从不回显的交互输入或标准输入读取
                               命令行参数可能被命令历史、进程查看工具和审计记录
  config show|validate         查看生效配置或验证本机配置
  config set intervalSeconds N 设置本机默认心跳间隔（5–3600 秒）
  service install|uninstall    安装或卸载` + serviceLabel + `服务
  service start|stop|restart|status
  update [--check]             检查或安装后台为本机分配的版本
  run                          前台运行，便于本机诊断

安装、登录、修改系统配置和更新系统安装时需要管理员权限。
`

func main() {
	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	paths, err := systemPaths()
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	app := application{
		version: version, build: build, trustKey: releaseKey, paths: paths,
		previewReleaseURL: previewReleaseURL,
		readInput:         os.Stdin, out: os.Stdout, diagnostics: os.Stderr,
		transport: &client.Transport{},
	}
	if err := app.run(ctx, os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

type application struct {
	version, build, trustKey string
	previewReleaseURL        string
	paths                    paths
	readInput                *os.File
	out, diagnostics         io.Writer
	transport                *client.Transport
}

func (app application) run(ctx context.Context, args []string) error {
	if len(args) == 0 {
		fmt.Fprint(app.out, help)
		return nil
	}
	cmd, rest := args[0], args[1:]
	if cmd == "help" || cmd == "--help" || cmd == "-h" ||
		(len(rest) == 1 && (rest[0] == "--help" || rest[0] == "-h")) {
		fmt.Fprint(app.out, help)
		return nil
	}
	switch cmd {
	case "version", "--version":
		if len(rest) != 0 {
			return errors.New("version 不接受参数")
		}
		fmt.Fprintf(app.out, "t-one-agent %s %s/%s %s\n", app.version, runtime.GOOS, runtime.GOARCH, app.build)
	case "login":
		return app.login(ctx, rest)
	case "config":
		return app.config(rest)
	case "service":
		return app.service(ctx, rest)
	case "update", "_auto-update":
		return app.update(ctx, cmd, rest)
	case "run":
		if len(rest) != 0 {
			return errors.New("run 不接受参数")
		}
		return app.runService(ctx)
	case "_service":
		return app.serviceMain(ctx, rest)
	default:
		return errors.New("未知命令，请运行 t-one-agent help")
	}
	return nil
}
