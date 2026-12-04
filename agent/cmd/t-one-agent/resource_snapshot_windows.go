package main

import "github.com/mu-xiao-tan/t-one/agent/internal/client"

// Windows 现阶段只发送心跳，不采集主机资源。
type resourceSampler struct{}

func (*resourceSampler) sample(bool) *client.ResourceSnapshot { return nil }
