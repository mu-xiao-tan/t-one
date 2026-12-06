package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"reflect"
	"regexp"
	"testing"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestMonitoringHistorySurvivesRestartUntilAcknowledged(t *testing.T) {
	state := t.TempDir()
	key := [32]byte{1}
	now := time.Unix(1_800_000_000, 0)
	open := func(key [32]byte) *monitoringSpool {
		t.Helper()
		spool, err := openMonitoringSpool(state, key, true)
		if err != nil {
			t.Fatal(err)
		}
		return spool
	}
	spool := open(key)
	if err := spool.recording(true); err != nil {
		t.Fatal(err)
	}
	usage := 42.0
	for _, at := range []time.Time{now.Add(-time.Minute), now.Add(-time.Minute), now} {
		if err := spool.append(client.MonitoringSample{At: at.UnixMilli(), ResourceSnapshot: client.ResourceSnapshot{CPUPercent: &usage}}); err != nil {
			t.Fatal(err)
		}
	}
	pending, err := spool.pending(now)
	if err != nil || len(pending) != 1 {
		t.Fatalf("pending = %v, err = %v; want one sealed request", pending, err)
	}
	replyLost := errors.New("server response lost")
	var first client.MonitoringReport
	err = spool.send(pending[0], func(report client.MonitoringReport) error {
		first = report
		return replyLost
	})
	if !errors.Is(err, replyLost) || first.Live != nil || len(first.Samples) != 2 || first.Samples[0].At != 1_799_999_940_000 || first.Samples[1].At != 1_800_000_000_000 ||
		first.Samples[0].CPUPercent == nil || *first.Samples[0].CPUPercent != 42 || !regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`).MatchString(first.ID) {
		t.Fatalf("failed history report = %+v, %v", first, err)
	}
	spool.lock.Close()

	rebound := open([32]byte{2})
	if rebound.wasRecording() {
		t.Fatal("a new device inherited the old device's capability")
	}
	if pending, err := rebound.pending(now); err != nil || len(pending) != 0 {
		t.Fatalf("a new device must not resend old device samples: %v %v", pending, err)
	}
	rebound.lock.Close()

	spool = open(key)
	defer spool.lock.Close()
	if !spool.wasRecording() {
		t.Fatal("restart lost previously negotiated resource-only capture")
	}
	if err := spool.append(client.MonitoringSample{At: now.Add(time.Minute).UnixMilli()}); err != nil {
		t.Fatal(err)
	}
	pending, err = spool.pending(now.Add(time.Minute))
	if err != nil || len(pending) != 1 {
		t.Fatalf("pending after restart = %v err = %v", pending, err)
	}
	if err := spool.send(pending[0], func(retry client.MonitoringReport) error {
		if !reflect.DeepEqual(retry, first) {
			t.Fatalf("resend changed UUID or payload: before=%+v after=%+v", first, retry)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(spool.dir, pending[0].name)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("acknowledged report was not removed: %v", err)
	}
	if pending, err := spool.pending(now.Add(time.Minute)); err != nil || len(pending) != 1 || pending[0].id == first.ID {
		t.Fatalf("new sample must remain independent after the previous acknowledgement: %v %v", pending, err)
	}
}

func TestExtendedHistorySurvivesOfflineRestartWithoutUsingLegacyFiles(t *testing.T) {
	state, key := t.TempDir(), [32]byte{1}
	now := time.Unix(1_800_000_000, 0)
	spool, err := openMonitoringSpool(state, key, true)
	if err != nil {
		t.Fatal(err)
	}
	if err := spool.recording(true); err != nil {
		t.Fatal(err)
	}
	if err := spool.recordingTelemetry(true); err != nil {
		t.Fatal(err)
	}
	for i := range client.MonitoringBatchSize {
		if err := spool.append(client.MonitoringSample{At: now.Add(time.Duration(i) * time.Minute).UnixMilli(),
			Telemetry: &client.HostTelemetry{Load: &client.HostLoad{One: float64(i), Five: 2, Fifteen: 3},
				Interfaces: []client.HostInterface{{HostDimension: client.HostDimension{ID: "0123456789abcdef", Name: "eth0"}, RXBytesPerSecond: new(1024.0)}}}}); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Stat(spool.path(monitoringStaging)); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("扩展采样不应进入旧 Agent 的缓冲文件：%v", err)
	}
	if err := spool.lock.Close(); err != nil {
		t.Fatal(err)
	}
	spool, err = openMonitoringSpool(state, key, false)
	if err != nil {
		t.Fatal(err)
	}
	defer spool.lock.Close()
	if !spool.wasRecording() || !spool.wasRecordingTelemetry() {
		t.Fatal("离线重启时丢失已协商的采样能力")
	}
	pending, err := spool.pending(now.Add(30 * time.Minute))
	if err != nil || len(pending) != 1 {
		t.Fatalf("重启后应有一个扩展批次：%v %v", pending, err)
	}
	if err := spool.send(pending[0], func(report client.MonitoringReport) error {
		if len(report.Samples) != 30 || report.Samples[29].Telemetry.Load.One != 29 || *report.Samples[0].Telemetry.Interfaces[0].RXBytesPerSecond != 1024 {
			t.Fatalf("扩展读数未完整重放：%+v", report)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestMonitoringHistoryDropsOnlyExpiredOrOverLimitBatches(t *testing.T) {
	spool, err := openMonitoringSpool(t.TempDir(), [32]byte{1}, true)
	if err != nil {
		t.Fatal(err)
	}
	defer spool.lock.Close()
	if err := spool.recording(true); err != nil {
		t.Fatal(err)
	}
	start := time.Unix(1_800_000_000, 0)
	writeBatch := func(at time.Time) string {
		t.Helper()
		if err := spool.append(client.MonitoringSample{At: at.UnixMilli()}); err != nil {
			t.Fatal(err)
		}
		batch, err := spool.seal(monitoringStaging, []client.MonitoringSample{{At: at.UnixMilli()}})
		if err != nil {
			t.Fatal(err)
		}
		return batch.name
	}
	expired := writeBatch(start.Add(-7 * 24 * time.Hour))
	oldest := writeBatch(start)
	for i := 1; i <= monitoringMaxBatches; i++ {
		writeBatch(start.Add(time.Duration(i) * time.Minute))
	}
	pending, err := spool.pending(start.Add(time.Duration(monitoringMaxBatches) * time.Minute))
	if err != nil || len(pending) != monitoringMaxBatches || pending[0].at != start.Add(time.Minute).UnixMilli() || pending[len(pending)-1].at != start.Add(time.Duration(monitoringMaxBatches)*time.Minute).UnixMilli() {
		t.Fatalf("retained batch window is wrong: n=%d err=%v", len(pending), err)
	}
	for _, name := range []string{expired, oldest} {
		if _, err := os.Stat(filepath.Join(spool.dir, name)); !errors.Is(err, fs.ErrNotExist) {
			t.Fatalf("%s was retained outside the configured bounds: %v", name, err)
		}
	}
}
