package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"os"
	"os/user"
	"strconv"
	"strings"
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
// 解析的内容与执行的内容必须来自同一次读取。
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
	data, err := readSystemDockerComposeFile(path)
	if err != nil {
		return err
	}
	return validateSystemDockerCompose(data)
}

func readSystemDockerComposeFile(path string) ([]byte, error) {
	file, err := openJSON(path) // 拒绝末级符号链接、FIFO 和设备文件。
	if err != nil {
		return nil, err
	}
	defer file.Close()
	data, err := io.ReadAll(io.LimitReader(file, dockerOutputLimit+1))
	if err != nil || len(data) > dockerOutputLimit {
		return nil, errors.New("Compose 文件超过限制或读取失败")
	}
	return data, nil
}

func approvedSystemDockerCompose(target dockerTargetConfig, image string) (string, error) {
	data, err := readSystemDockerComposeFile(target.ComposeFile)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(data)
	if hex.EncodeToString(sum[:]) != target.ComposeSHA256 {
		return "", errors.New("Compose 内容与管理员批准的摘要不一致")
	}
	if err := validateSystemDockerCompose(data); err != nil {
		return "", err
	}
	if image == "" {
		return string(data), nil
	}
	var document yaml.Node
	if err := yaml.Unmarshal(data, &document); err != nil {
		return "", err
	}
	field := systemComposeValue(document.Content[0], "services")
	field = systemComposeValue(field, target.Service)
	field = systemComposeValue(field, "image")
	repository, digest, pinned := strings.Cut(image, "@")
	if field == nil || field.Kind != yaml.ScalarNode || !pinned || imageRepository(repository) != imageRepository(target.Image) || !dockerDigest.MatchString(digest) {
		return "", errors.New("无法固定目标服务的镜像摘要")
	}
	field.Value, field.Tag, field.Style = image, "!!str", yaml.DoubleQuotedStyle
	encoded, err := yaml.Marshal(&document)
	return string(encoded), err
}

func systemComposeValue(node *yaml.Node, key string) *yaml.Node {
	if node == nil || node.Kind != yaml.MappingNode {
		return nil
	}
	var found *yaml.Node
	for i := 0; i < len(node.Content); i += 2 {
		if node.Content[i].Value == key {
			if found != nil {
				return nil
			}
			found = node.Content[i+1]
		}
	}
	return found
}
