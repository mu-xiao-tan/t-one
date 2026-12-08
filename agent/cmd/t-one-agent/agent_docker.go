package main

import (
	"context"
	"errors"
	"net/http"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func (app application) runAgentDocker(ctx context.Context, id identity) {
	local := newDockerLocalClient()
	defer local.close()
	app.syncAgentDocker(ctx, id, local)
}

type dockerSnapshotOptions struct{ candidateImage, imageCheck bool }

type dockerLocal interface {
	snapshot(context.Context, dockerSnapshotOptions) client.DockerSnapshot
	update(context.Context, client.DockerJob) *client.DockerResult
}

func (app application) syncAgentDocker(ctx context.Context, id identity, local dockerLocal) {
	negotiated := false
	var options dockerSnapshotOptions
	var pending *client.DockerResult
	for ctx.Err() == nil {
		delay := 30 * time.Second
		if !negotiated {
			capabilities, err := app.transport.SyncDocker(ctx, id.Server, id.Credential, nil)
			if err == nil {
				negotiated = true
				options = dockerSnapshotOptions{capabilities.CandidateImage, capabilities.ImageCheck}
			} else {
				// 旧服务端无此 API；不要触发本机探测，更不影响原有心跳。
				delay = 5 * time.Minute
			}
		}
		if negotiated {
			if pending != nil {
				err := app.transport.ReportDocker(ctx, id.Server, id.Credential, *pending)
				var rejected *client.HTTPError
				if err == nil {
					pending = nil
				} else if errors.As(err, &rejected) {
					switch rejected.Status {
					case http.StatusNotFound, http.StatusMethodNotAllowed, http.StatusUnauthorized, http.StatusForbidden:
						// 保留助手中的持久回执；能力或凭据恢复后重新协商，不影响旧版心跳。
						pending = nil
						negotiated = false
						delay = 5 * time.Minute
					case http.StatusConflict:
						pending = nil
					}
				}
			}
			if negotiated && pending == nil {
				snapshot := local.snapshot(ctx, options)
				response, err := app.transport.SyncDocker(ctx, id.Server, id.Credential, &snapshot)
				var rejected *client.HTTPError
				switch {
				case err == nil && response.Job != nil:
					pending = local.update(ctx, *response.Job)
					if pending != nil {
						delay = time.Second
					}
				case errors.As(err, &rejected):
					switch rejected.Status {
					case http.StatusNotFound, http.StatusMethodNotAllowed:
						negotiated = false
						delay = 5 * time.Minute
					case http.StatusBadRequest, http.StatusUnprocessableEntity:
						// 服务端可能已回退至旧版；先发送空请求重新协商。
						if options.candidateImage || options.imageCheck {
							negotiated = false
						}
					}
				}
			}
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return
		case <-timer.C:
		}
	}
}
