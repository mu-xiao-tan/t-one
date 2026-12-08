package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const (
	dockerHelperConfig = "/etc/t-one-agent-docker/config.json"
	dockerHelperState  = "/var/lib/t-one-agent-docker"
	dockerBinary       = "/usr/bin/docker"
	dockerMaxRows      = 16
	dockerOutputLimit  = 1 << 20
	dockerSystemMode   = "rootfulManaged"
)

var (
	dockerHex        = regexp.MustCompile(`^[a-f0-9]{64}$`)
	dockerDigest     = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
	dockerUUID       = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	dockerName       = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$`)
	dockerProject    = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,95}$`)
	dockerImage      = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$`)
	dockerTagged     = regexp.MustCompile(`^[a-z0-9][a-z0-9._:/-]*:[A-Za-z0-9_][A-Za-z0-9_.-]*$`)
	dockerUserSocket = regexp.MustCompile(`^/run/user/[1-9][0-9]*/docker\.sock$`)
)

type dockerTargetConfig struct {
	Project       string `json:"project"`
	Service       string `json:"service"`
	ComposeFile   string `json:"composeFile"`
	ComposeSHA256 string `json:"composeSha256,omitempty"`
	Image         string `json:"image"`
	AllowUpdate   bool   `json:"allowUpdate"`
}

type dockerHelperConfigFile struct {
	Mode    string               `json:"mode"`
	Socket  string               `json:"socket"`
	Targets []dockerTargetConfig `json:"targets"`
}

func canonicalDockerPath(path string) bool {
	return filepath.IsAbs(path) && filepath.Clean(path) == path && !strings.ContainsAny(path, ",\r\n")
}

func trustedDockerPath(path string, finalDirectory bool) error {
	if !canonicalDockerPath(path) {
		return errors.New("Docker 助手要求绝对且规范的本机路径")
	}
	for current := path; ; current = filepath.Dir(current) {
		info, err := os.Lstat(current)
		if err != nil {
			return err
		}
		stat, ok := info.Sys().(*syscall.Stat_t)
		directory := current != path || finalDirectory
		if !ok || stat.Uid != 0 || info.Mode().Perm()&0022 != 0 ||
			(directory && !info.IsDir()) || (!directory && !info.Mode().IsRegular()) {
			return errors.New("Docker 助手的配置、Compose 文件及父目录必须由 root 拥有且禁止组和其他用户写入，不允许符号链接")
		}
		if current == "/" {
			return nil
		}
	}
}

func loadDockerHelperConfig(allowSystem bool) (dockerHelperConfigFile, error) {
	var zero dockerHelperConfigFile
	if err := trustedDockerPath(dockerHelperConfig, false); err != nil {
		return zero, err
	}
	cfg, err := readJSON[dockerHelperConfigFile](dockerHelperConfig)
	if err != nil {
		return zero, err
	}
	switch cfg.Mode {
	case "rootless":
		if !dockerUserSocket.MatchString(cfg.Socket) || cfg.Socket != fmt.Sprintf("/run/user/%d/docker.sock", os.Geteuid()) {
			return zero, errors.New("Rootless 模式必须使用助手账号自己的 Docker Unix socket")
		}
	case dockerSystemMode:
		if !allowSystem || cfg.Socket != dockerEngineSocket {
			return zero, errors.New("系统级更新必须由标准安装器启动并使用系统 Docker socket")
		}
	case "rootfulObserve":
		if !filepath.IsAbs(cfg.Socket) || filepath.Clean(cfg.Socket) != cfg.Socket || strings.ContainsAny(cfg.Socket, "\r\n") {
			return zero, errors.New("Docker 观察 socket 配置无效")
		}
	default:
		return zero, errors.New("Docker 助手模式无效")
	}
	if len(cfg.Targets) > dockerMaxRows {
		return zero, errors.New("Docker 本地允许名单最多 16 项")
	}
	seen := make(map[string]bool, len(cfg.Targets))
	for _, target := range cfg.Targets {
		key := target.Project + "\x00" + target.Service
		if seen[key] || !dockerProject.MatchString(target.Project) || !dockerName.MatchString(target.Service) || len(target.Image) > 255 || !dockerTagged.MatchString(target.Image) ||
			(target.AllowUpdate && cfg.Mode == "rootfulObserve") {
			return zero, errors.New("Docker 本地允许名单或更新设置无效")
		}
		if target.ComposeSHA256 != "" {
			if cfg.Mode != dockerSystemMode || !dockerHex.MatchString(target.ComposeSHA256) || !canonicalDockerPath(target.ComposeFile) {
				return zero, errors.New("固定 Compose 摘要只适用于系统级 Docker，且必须指定规范路径和 SHA-256")
			}
		} else if err := trustedDockerPath(target.ComposeFile, false); err != nil {
			return zero, err
		}
		seen[key] = true
	}
	return cfg, nil
}

type dockerLimitedOutput struct{ data []byte }

func (o *dockerLimitedOutput) Write(p []byte) (int, error) {
	if len(p) > dockerOutputLimit-len(o.data) {
		return 0, errors.New("Docker 输出超过限制")
	}
	o.data = append(o.data, p...)
	return len(p), nil
}

type dockerRunner interface {
	run(context.Context, string, string, ...string) ([]byte, error)
}

type dockerCLI struct{ socket, home string }

func (d dockerCLI) run(ctx context.Context, dir, stdin string, args ...string) ([]byte, error) {
	// 参数由固定操作及本机配置构造。继承环境可能改写上下文、配置或 Compose 行为，因此不使用。
	cmd := exec.CommandContext(ctx, dockerBinary, append([]string{"--host", "unix://" + d.socket}, args...)...)
	cmd.Dir = dir
	cmd.Env = []string{"HOME=" + d.home, "DOCKER_CONFIG=" + filepath.Join(d.home, ".docker"), "PATH=/usr/bin:/bin", "LANG=C", "COMPOSE_DISABLE_ENV_FILE=1", "COMPOSE_MENU=false"}
	if stdin != "" {
		cmd.Stdin = strings.NewReader(stdin)
	}
	var out dockerLimitedOutput
	cmd.Stdout = &out
	err := cmd.Run() // 不将 Docker 输出或错误转发到 Agent 或看板（可能包含本机敏感信息）。
	return out.data, err
}

type dockerHelper struct {
	cfg         dockerHelperConfigFile
	runner      dockerRunner
	journalPath string
	observeOnly bool
	mu          sync.Mutex
	registryCtx context.Context
	registryMu  sync.Mutex
	registry    [dockerMaxRows]dockerRegistryCheck
	observed    map[dockerObservedRef]*dockerRegistryCheck
}

func (h *dockerHelper) allowsUpdates() bool {
	return !h.observeOnly && (h.cfg.Mode == "rootless" || h.cfg.Mode == dockerSystemMode)
}

func (app application) runDockerHelper(ctx context.Context, args []string) error {
	managed := len(args) == 1 && args[0] == "--managed-observe"
	// 保留原启动参数，二进制回退时旧版本仍可只读观察。
	system := managed && os.Getenv("T_ONE_DOCKER_SYSTEM_MANAGED") == "1"
	observe := managed && !system
	if (!managed && len(args) != 0) || os.Geteuid() == 0 || os.Getenv("LISTEN_PID") != strconv.Itoa(os.Getpid()) || os.Getenv("LISTEN_FDS") != "1" {
		return errors.New("Docker 助手必须以独立非 root 账号由系统的 socket 单元启动")
	}
	mainAgent, err := user.Lookup(serviceAccount)
	if err != nil || mainAgent.Uid == strconv.Itoa(os.Geteuid()) {
		return errors.New("Docker 助手不能与主 Agent 共用系统账号")
	}
	cfg := dockerHelperConfigFile{Mode: "rootfulObserve", Socket: dockerEngineSocket}
	if !observe {
		cfg, err = loadDockerHelperConfig(system)
		if err != nil {
			return err
		}
		if system && cfg.Mode != dockerSystemMode {
			return errors.New("系统级助手只接受系统级更新配置")
		}
		if system {
			if err := verifySystemDockerSocket(); err != nil {
				return err
			}
		}
		state, err := os.Lstat(dockerHelperState)
		if system {
			// DynamicUser 的 StateDirectory 在 systemd 的挂载命名空间中受保护。
			state, err = os.Stat(dockerHelperState)
		}
		if err != nil {
			return err
		}
		stat, ok := state.Sys().(*syscall.Stat_t)
		if !ok || !state.IsDir() || stat.Uid != uint32(os.Geteuid()) || state.Mode().Perm() != 0700 {
			return errors.New("Docker 助手的状态目录必须归独立助手账号所有且权限为 0700")
		}
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) {
		return errors.New("Docker 助手账号需要本机 HOME")
	}
	file := os.NewFile(3, "docker-helper-socket")
	listener, err := net.FileListener(file)
	file.Close()
	if err != nil {
		return err
	}
	defer listener.Close()
	address, ok := listener.Addr().(*net.UnixAddr)
	if !ok || address.Name != dockerHelperSocket {
		return errors.New("Docker 助手未获得固定 Unix 监听地址")
	}
	registryCtx, stopRegistry := context.WithCancel(ctx)
	defer stopRegistry()
	h := &dockerHelper{cfg: cfg, runner: dockerCLI{cfg.Socket, home}, journalPath: filepath.Join(dockerHelperState, "journal.json"), observeOnly: observe, registryCtx: registryCtx}
	if h.allowsUpdates() {
		if err := h.recover(ctx); err != nil {
			return err
		}
	}
	server := &http.Server{Handler: h, ReadHeaderTimeout: 3 * time.Second, ReadTimeout: 5 * time.Second, IdleTimeout: time.Second, MaxHeaderBytes: 4096}
	stopped := make(chan struct{})
	defer close(stopped)
	go func() {
		select {
		case <-ctx.Done():
			shutdown, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
			defer cancel()
			_ = server.Shutdown(shutdown)
		case <-stopped:
		}
	}()
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	// Serve 在 Shutdown 关闭监听时立即返回；等进行中的事务完成，避免中断回滚。
	h.mu.Lock()
	h.mu.Unlock()
	return nil
}

func (h *dockerHelper) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.RawQuery != "" {
		http.NotFound(w, r)
		return
	}
	if !h.mu.TryLock() {
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	defer h.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	switch {
	case r.Method == http.MethodGet && r.URL.Path == "/v1/snapshot":
		ctx, cancel := context.WithTimeout(r.Context(), 50*time.Second)
		defer cancel()
		options := dockerSnapshotOptions{r.Header.Get(dockerCandidateHeader) == "true", r.Header.Get(dockerImageCheckHeader) == "true"}
		_ = json.NewEncoder(w).Encode(h.snapshot(ctx, options))
	case r.Method == http.MethodPost && r.URL.Path == "/v1/update" && h.allowsUpdates():
		var job client.DockerJob
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 2048))
		d.DisallowUnknownFields()
		if d.Decode(&job) != nil || d.Decode(new(any)) != io.EOF || !validDockerJob(job) {
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		// 一旦领取，主 Agent 断线不应终止操作或中断回滚。
		out, err := h.execute(job)
		if err != nil {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_ = json.NewEncoder(w).Encode(out)
	default:
		http.NotFound(w, r)
	}
}

func validDockerJob(job client.DockerJob) bool {
	return dockerUUID.MatchString(job.ID) && dockerHex.MatchString(job.Target) && dockerHex.MatchString(job.ContainerID) &&
		dockerDigest.MatchString(job.SourceID) && dockerDigest.MatchString(job.Digest) && !job.Deadline.IsZero()
}
