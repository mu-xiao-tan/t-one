package main

import (
	"testing"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestHostTelemetryRatesTrackSameDeviceAndValidAdjacentCounters(t *testing.T) {
	var sampler hostTelemetrySampler
	start := time.Unix(1_800_000_000, 0)
	ethernet := client.HostDimension{ID: "0123456789abcdef", Name: "eth0"}
	disk := client.HostDimension{ID: "fedcba9876543210", Name: "sda"}
	sample := func(second int, rx, tx uint64, rxOK bool, diskReads uint64, interfacePresent bool) *client.HostTelemetry {
		var interfaces []interfaceReading
		if interfacePresent {
			interfaces = []interfaceReading{{HostDimension: ethernet, telemetryCounters: telemetryCounters{rx, tx, rxOK, true}, rxLink: 1_000_000_000}}
		}
		return sampler.update(start.Add(time.Duration(second)*time.Second), nil, nil, interfaces,
			[]diskReading{{HostDimension: disk, telemetryCounters: telemetryCounters{diskReads, 20, true, true}}})
	}
	first := sample(0, 100, 900, true, 40, true)
	if first.Interfaces[0].RXBytesPerSecond != nil || first.DiskIO[0].ReadBytesPerSecond != nil {
		t.Fatal("首个采样没有前值，不能计算速率")
	}
	next := sample(75, 250, 900, true, 790, true)
	iface, io := next.Interfaces[0], next.DiskIO[0]
	if iface.RXBytesPerSecond == nil || *iface.RXBytesPerSecond != 2 || iface.TXBytesPerSecond == nil || *iface.TXBytesPerSecond != 0 ||
		io.ReadBytesPerSecond == nil || *io.ReadBytesPerSecond != 10 || iface.RXLinkBits == nil || *iface.RXLinkBits != 1_000_000_000 || iface.TXLinkBits != nil {
		t.Fatalf("真实间隔、零速率或链路速率处理有误：%+v %+v", iface, io)
	}
	reset := sample(135, 5, 960, true, 790, true)
	if reset.Interfaces[0].RXBytesPerSecond != nil || reset.Interfaces[0].TXBytesPerSecond == nil || *reset.Interfaces[0].TXBytesPerSecond != 1 {
		t.Fatal("接收计数器重置不能产生速率或影响独立的发送速率")
	}
	missing := sample(195, 0, 1020, false, 790, true)
	if missing.Interfaces[0].RXBytes != nil || missing.Interfaces[0].RXBytesPerSecond != nil {
		t.Fatal("缺读不能显示零或复用旧读数")
	}
	resumed := sample(255, 125, 1020, true, 790, true)
	if resumed.Interfaces[0].RXBytesPerSecond != nil {
		t.Fatal("跨缺测区间不能补算速率")
	}
	removed := sample(315, 0, 0, false, 790, false)
	if len(removed.Interfaces) != 0 {
		t.Fatal("缺失接口不应出现在当前观测")
	}
	reappeared := sample(375, 180, 1080, true, 790, true)
	if reappeared.Interfaces[0].RXBytesPerSecond != nil || reappeared.Interfaces[0].TXBytesPerSecond != nil {
		t.Fatal("接口重新出现时不能复用旧前值")
	}
	gap := sample(495, 2000, 2000, true, 900, true)
	if gap.Interfaces[0].RXBytesPerSecond != nil || gap.DiskIO[0].ReadBytesPerSecond != nil {
		t.Fatal("跳过采样窗口后不能把长区间均值充当分钟速率")
	}
}
