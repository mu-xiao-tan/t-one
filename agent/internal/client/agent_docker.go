package client

import (
	"context"
	"time"
)

type DockerContainer struct {
	Target          string            `json:"target"`
	ContainerID     string            `json:"containerId"`
	Name            string            `json:"name"`
	Project         *string           `json:"project"`
	Service         *string           `json:"service"`
	Status          string            `json:"status"`
	Health          string            `json:"health"`
	Image           string            `json:"image"`
	SourceID        string            `json:"sourceId"`
	InstalledDigest *string           `json:"installedDigest"`
	RemoteDigest    *string           `json:"remoteDigest"`
	CandidateImage  *string           `json:"candidateImage,omitempty"`
	ImageCheck      *DockerImageCheck `json:"imageCheck,omitempty"`
	Eligibility     string            `json:"eligibility"`
}

type DockerImageCheck struct {
	Status    string     `json:"status"`
	CheckedAt *time.Time `json:"checkedAt,omitempty"`
}

type DockerSnapshot struct {
	Availability string            `json:"availability"`
	Containers   []DockerContainer `json:"containers"`
	Truncated    bool              `json:"truncated"`
}

type DockerJob struct {
	ID          string    `json:"id"`
	Target      string    `json:"target"`
	ContainerID string    `json:"containerId"`
	SourceID    string    `json:"sourceId"`
	Digest      string    `json:"digest"`
	Deadline    time.Time `json:"deadline"`
}

type DockerResult struct {
	ID     string  `json:"id"`
	Status string  `json:"status"`
	Reason *string `json:"reason"`
}

type DockerSyncResponse struct {
	Job            *DockerJob `json:"job"`
	CandidateImage bool       `json:"candidateImage"`
	ImageCheck     bool       `json:"imageCheck"`
}

func (t *Transport) SyncDocker(ctx context.Context, server, credential string, snapshot *DockerSnapshot) (DockerSyncResponse, error) {
	return postWithStatus[DockerSyncResponse](ctx, t, server, "dockerSync", credential, struct {
		Snapshot *DockerSnapshot `json:"snapshot,omitempty"`
	}{snapshot}, false)
}

func (t *Transport) ReportDocker(ctx context.Context, server, credential string, result DockerResult) error {
	_, err := postWithStatus[struct{}](ctx, t, server, "dockerResult", credential, result, false)
	return err
}
