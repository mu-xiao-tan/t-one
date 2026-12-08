package main

import (
	"context"
	"errors"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

type dockerLocalClient struct{}

func newDockerLocalClient() dockerLocalClient { return dockerLocalClient{} }
func (dockerLocalClient) close()              {}
func (dockerLocalClient) snapshot(context.Context, dockerSnapshotOptions) client.DockerSnapshot {
	return client.DockerSnapshot{Availability: "unsupported", Containers: []client.DockerContainer{}}
}
func (dockerLocalClient) update(context.Context, client.DockerJob) *client.DockerResult { return nil }

func (app application) runDockerHelper(context.Context, []string) error {
	return errors.New("当前系统不支持 Docker 助手")
}
