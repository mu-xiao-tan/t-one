package main

import (
	"bytes"
	"errors"
	"io"
	"os"
	"os/user"
	"strconv"
	"syscall"

	"go.yaml.in/yaml/v3"
)

func verifySystemDockerSocket() error {
	group, err := user.LookupGroup("docker")
	if err != nil {
		return err
	}
	gid, err := strconv.ParseUint(group.Gid, 10, 32)
	if err != nil || gid == 0 {
		return errors.New("Docker 系统组无效")
	}
	if err := trustedDockerPath("/run", true); err != nil {
		return err
	}
	info, err := os.Lstat(dockerEngineSocket)
	if err != nil {
		return err
	}
	stat, ok := info.Sys().(*syscall.Stat_t)
	if !ok || stat.Uid != 0 || stat.Gid != uint32(gid) || info.Mode()&os.ModeSocket == 0 || info.Mode().Perm()&0007 != 0 {
		return errors.New("系统 Docker socket 必须属于 root:docker 且禁止其他用户访问")
	}
	return nil
}

// 系统级换版以单个 root 保护的 Compose 文件为授权边界，不读取其他部署配置。
func validateSystemDockerCompose(data []byte) error {
	decoder := yaml.NewDecoder(bytes.NewReader(data))
	var document, extra yaml.Node
	if err := decoder.Decode(&document); err != nil || decoder.Decode(&extra) != io.EOF ||
		len(document.Content) != 1 || document.Content[0].Kind != yaml.MappingNode {
		return errors.New("系统级换版要求单一 Compose 文档")
	}
	if !systemComposeFields(document.Content[0], "") {
		return errors.New("系统级换版不支持引用外部 Compose 配置、环境文件、文件型 secret 或 config")
	}
	return nil
}

func systemComposeFields(node *yaml.Node, parent string) bool {
	if node.Kind == yaml.AliasNode {
		return false // 不允许合并字段绕过本地配置检查。
	}
	for i := 0; i < len(node.Content); i++ {
		child := node.Content[i]
		key := parent
		if node.Kind == yaml.MappingNode {
			if child.Kind != yaml.ScalarNode || child.Value == "<<" {
				return false
			}
			if parent == "" && child.Value == "include" {
				return false
			}
			switch parent {
			case "service":
				if child.Value == "extends" || child.Value == "env_file" || child.Value == "label_file" {
					return false
				}
			case "fileResource":
				if child.Value == "file" || child.Value == "environment" {
					return false
				}
			}
			switch {
			case parent == "" && child.Value == "services":
				key = "services"
			case parent == "" && (child.Value == "secrets" || child.Value == "configs"):
				key = "fileResources"
			case parent == "services":
				key = "service"
			case parent == "fileResources":
				key = "fileResource"
			default:
				key = "value"
			}
			i++
			child = node.Content[i]
		}
		if !systemComposeFields(child, key) {
			return false
		}
	}
	return true
}

func validateSystemDockerComposeFile(path string) error {
	file, err := os.Open(path)
	if err != nil {
		return err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, dockerOutputLimit+1))
	if err != nil || len(data) > dockerOutputLimit {
		return errors.New("Compose 文件超过限制或读取失败")
	}
	return validateSystemDockerCompose(data)
}
