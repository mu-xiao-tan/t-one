package main

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const (
	monitoringMinute   = time.Minute
	monitoringLiveTTL  = 30 * time.Second
	monitoringSendTime = 3 * time.Second
	monitoringMaxSends = 8
)

type monitoringUpdate struct{ policy *client.MonitoringPolicy }

func (app application) startMonitoring(ctx context.Context, id identity, key [32]byte) (func(*client.MonitoringPolicy), func()) {
	ctx, cancel := context.WithCancel(ctx)
	var latest atomic.Pointer[monitoringUpdate]
	wake := make(chan struct{}, 1)
	done := make(chan struct{})
	go func() {
		defer close(done)
		app.monitor(ctx, id, key, &latest, wake)
	}()
	setPolicy := func(policy *client.MonitoringPolicy) {
		current := latest.Load()
		if current != nil && sameMonitoringRevision(current.policy, policy) {
			return
		}
		latest.Store(&monitoringUpdate{policy: policy})
		select {
		case wake <- struct{}{}:
		default:
		}
	}
	return setPolicy, func() {
		cancel()
		<-done
	}
}

func sameMonitoringRevision(left, right *client.MonitoringPolicy) bool {
	if left == nil || right == nil {
		return left == right
	}
	return left.Revision == right.Revision && left.TelemetryVersion == right.TelemetryVersion
}

func (app application) monitor(ctx context.Context, id identity, key [32]byte, latest *atomic.Pointer[monitoringUpdate], wake <-chan struct{}) {
	spool, err := openMonitoringSpool(app.paths.state, key, false)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		fmt.Fprintf(app.diagnostics, "无法打开主机监测缓冲区：%v\n", err)
	}
	defer func() {
		if spool != nil {
			spool.lock.Close()
		}
	}()
	var sampler resourceSampler
	var telemetrySampler hostTelemetrySampler
	var scanner processScanner
	var lastMinute, sampledAt time.Time
	var lastStorageError string
	timer := time.NewTimer(0)
	defer timer.Stop()
	reportStorageError := func(err error) {
		if err == nil {
			lastStorageError = ""
		} else if message := err.Error(); message != lastStorageError {
			fmt.Fprintf(app.diagnostics, "主机监测缓冲区不可用：%v\n", err)
			lastStorageError = message
		}
	}
	for ctx.Err() == nil {
		select {
		case <-ctx.Done():
			return
		case <-wake:
		case <-timer.C:
		}
		now := time.Now()
		minute := now.Truncate(monitoringMinute)
		timer.Reset(time.Until(minute.Add(monitoringMinute)))
		update := latest.Load()
		if spool == nil && update != nil && update.policy != nil {
			spool, err = openMonitoringSpool(app.paths.state, key, true)
			reportStorageError(err)
		}
		if spool == nil {
			continue
		}
		if update != nil {
			err := spool.recording(update.policy != nil)
			if err == nil {
				err = spool.recordingTelemetry(update.policy != nil && update.policy.TelemetryVersion == 1)
			}
			reportStorageError(err)
			if err != nil {
				continue
			}
		}
		if update == nil && !spool.wasRecording() || update != nil && update.policy == nil {
			sampler = resourceSampler{}
			telemetrySampler = hostTelemetrySampler{}
			scanner = processScanner{}
			reportStorageError(spool.prune(now))
			continue
		}
		if !minute.After(lastMinute) {
			continue
		}
		// Don't treat a skipped minute or a short startup interval as a full minute.
		if !minute.Equal(lastMinute.Add(monitoringMinute)) || now.Sub(sampledAt) < monitoringMinute/2 {
			sampler = resourceSampler{}
			telemetrySampler = hostTelemetrySampler{}
			scanner = processScanner{}
		}
		lastMinute, sampledAt = minute, now
		resources := sampler.monitorSample()
		sample := client.MonitoringSample{At: minute.UnixMilli()}
		if resources != nil {
			sample.ResourceSnapshot = *resources
		}
		if update != nil && update.policy.TelemetryVersion == 1 || update == nil && spool.wasRecordingTelemetry() {
			sample.Telemetry = telemetrySampler.sample(now)
		} else {
			telemetrySampler = hostTelemetrySampler{}
		}
		if err := spool.prune(now); err != nil {
			reportStorageError(err)
		} else {
			reportStorageError(spool.append(sample))
		}
		if update == nil || latest.Load() != update || ctx.Err() != nil {
			// During an offline restart only the resource timeline is retained.
			continue
		}
		policy := update.policy
		live := collectMonitoringLive(ctx, policy, &scanner, resources)
		live.Telemetry = sample.Telemetry
		if time.Since(now) < monitoringLiveTTL-monitoringSendTime && latest.Load() == update && ctx.Err() == nil {
			// Live process/probe data is never written to disk or retried as a later observation.
			_ = app.sendMonitoring(ctx, id, client.MonitoringReport{ID: newMonitoringID(), Samples: []client.MonitoringSample{}, Live: &live})
		}
		batches, err := spool.pending(time.Now())
		if err != nil {
			reportStorageError(err)
			continue
		}
		for _, batch := range batches[:min(monitoringMaxSends, len(batches))] {
			if ctx.Err() != nil || latest.Load() != update {
				break
			}
			if err := spool.send(batch, func(report client.MonitoringReport) error {
				return app.sendMonitoring(ctx, id, report.ForMonitoringPolicy(policy))
			}); err != nil {
				break // Keep the immutable payload and UUID for the next attempt.
			}
		}
	}
}

func collectMonitoringLive(ctx context.Context, policy *client.MonitoringPolicy, scanner *processScanner, resources *client.ResourceSnapshot) client.MonitoringLive {
	live := client.MonitoringLive{
		At: time.Now().UnixMilli(), Revision: policy.Revision, Resources: resources,
		Probes: make([]client.MonitoringProbe, len(policy.ProbeURLs)),
	}
	var probes sync.WaitGroup
	for i, target := range policy.ProbeURLs {
		probes.Go(func() {
			dialer := net.Dialer{Timeout: probeTimeout / 2}
			live.Probes[i] = (probeNetwork{lookup: probeResolver.LookupNetIP, dial: dialer.DialContext}).get(ctx, target)
		})
	}
	live.Processes = scanner.scan(ctx, "/proc", policy.ProcessNames)
	probes.Wait()
	return live
}

func (app application) sendMonitoring(ctx context.Context, id identity, report client.MonitoringReport) error {
	ctx, cancel := context.WithTimeout(ctx, monitoringSendTime)
	defer cancel()
	return app.transport.ReportMonitoring(ctx, id.Server, id.Credential, report)
}
