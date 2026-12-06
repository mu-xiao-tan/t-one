package main

import (
	"context"
	"crypto/ed25519"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
	"github.com/mu-xiao-tan/t-one/agent/internal/update"
)

// The fixed updater and its channel are established together at installation.
// A downloaded binary or a second installer must not repurpose a formal layout.
func (app application) checkUpdateChannel(updater string, createMarker func(string) error) error {
	marker := filepath.Join(app.paths.root, ".preview-updates")
	info, err := os.Lstat(marker)
	if err == nil {
		if !info.IsDir() || app.previewReleaseURL == "" {
			return errors.New("Agent 构建与已安装的更新渠道不匹配")
		}
		return nil
	}
	if !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if app.previewReleaseURL == "" {
		return nil
	}
	if createMarker == nil {
		return errors.New("测试更新包只能管理独立安装的测试 Agent")
	}
	for _, name := range [...]string{updater, "current"} {
		if _, err := os.Lstat(filepath.Join(app.paths.root, name)); !errors.Is(err, os.ErrNotExist) {
			return errors.New("测试更新包需要独立安装，不能覆盖现有 Agent 更新器或版本")
		}
	}
	return createMarker(marker)
}

func (app application) updateController(kernel string, controls update.Service) (update.Controller, error) {
	var key ed25519.PublicKey
	if app.trustKey != "" {
		decoded, err := base64.StdEncoding.DecodeString(app.trustKey)
		if err != nil || len(decoded) != ed25519.PublicKeySize {
			return update.Controller{}, errors.New("构建内置的更新公钥无效")
		}
		key = ed25519.PublicKey(decoded)
	}
	return update.Controller{
		Root:     app.paths.root,
		Store:    update.Store{PublicKey: key, PreviewURL: app.previewReleaseURL},
		Identity: update.Identity{OS: runtime.GOOS, Arch: runtime.GOARCH, Build: app.build, Protocol: 1, Kernel: kernel},
		Service:  controls,
		Report: func(ctx context.Context, result update.Result) error {
			id, err := app.paths.loadIdentity()
			if err != nil {
				return err
			}
			err = app.transport.Report(ctx, id.Server, id.Credential, client.UpdateResult{ID: result.ID, Version: result.Version, Status: result.Status, Message: result.Message})
			var response *client.HTTPError
			if result.Status != update.Updating && errors.As(err, &response) && response.Status == 404 {
				// 重绑定后旧结果不属于新身份，但不锁死后续更新。
				return nil
			}
			return err
		},
	}, nil
}

func (app application) update(ctx context.Context, commandName string, args []string) error {
	check := len(args) == 1 && args[0] == "--check" && commandName == "update"
	if len(args) != 0 && !check {
		return errors.New("用法：t-one-agent update [--check]")
	}
	if err := adminRequired(); err != nil {
		return err
	}
	if err := app.installedForUpdate(); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 4*time.Minute)
	defer cancel()
	ctl, err := app.controller(ctx)
	if err != nil {
		return err
	}
	if !check {
		if _, err := ctl.Recover(ctx); err != nil {
			return err
		}
	}
	id, err := app.paths.loadIdentity()
	if err != nil {
		return err
	}
	assigned, err := app.transport.UpdatePolicy(ctx, id.Server, id.Credential)
	if err != nil {
		return err
	}
	if assigned == nil {
		if commandName == "update" {
			fmt.Fprintln(app.out, "当前设备没有待安装的版本。")
		}
		return nil
	}
	if assigned.ID == "" || strings.TrimSpace(assigned.Version) == "" {
		return errors.New("后台更新策略无效")
	}
	if check {
		resolved, err := ctl.Check(ctx, assigned.Version)
		if err != nil {
			return err
		}
		if resolved == "" {
			fmt.Fprintln(app.out, "目标版本已安装，无需更新。")
			return nil
		}
		fmt.Fprintf(app.out, "已验证目标版本：%s\n", resolved)
		return nil
	}
	result, err := ctl.Apply(ctx, update.Request{ID: assigned.ID, Version: assigned.Version})
	if result.Status != "" {
		fmt.Fprintf(app.out, "%s %s\n", result.Version, result.Status)
	}
	return err
}
