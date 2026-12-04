package main

import (
	"context"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

// Windows continues to use only the existing heartbeat and update protocol.
func (application) startMonitoring(context.Context, identity, [32]byte) (func(*client.MonitoringPolicy), func()) {
	return nil, func() {}
}
