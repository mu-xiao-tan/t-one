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
	return left.Revision == right.Revision && left.TelemetryVersion == right.TelemetryVersion &&
		left.SampleIntervalSeconds == right.SampleIntervalSeconds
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
	var secondsAt, secondsSampledAt time.Time
	var secondsInterval time.Duration
	var secondsSampler resourceSampler
	var secondsTelemetry hostTelemetrySampler
	var secondsScanner processScanner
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
		update := latest.Load()
		var policy *client.MonitoringPolicy
		if update != nil {
			policy = update.policy
		}
		interval := time.Duration(0)
		if policy != nil {
			interval = time.Duration(policy.SampleIntervalSeconds) * time.Second
		}
		next := minute.Add(monitoringMinute)
		var second time.Time
		if interval > 0 {
			second = now.Truncate(interval)
			if nextSecond := second.Add(interval); nextSecond.Before(next) {
				next = nextSecond
			}
		}
		timer.Reset(time.Until(next))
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
		if interval != secondsInterval {
			secondsAt = time.Time{}
			secondsInterval = interval
		}
		if interval > 0 && second.After(secondsAt) {
			if !second.Equal(secondsAt.Add(interval)) || now.Sub(secondsSampledAt) < interval/2 {
				secondsSampler = resourceSampler{}
				secondsTelemetry = hostTelemetrySampler{cadence: interval}
				secondsScanner = processScanner{}
			}
			secondsAt, secondsSampledAt = second, now
			sample := client.MonitoringSample{At: second.UnixMilli(), SpanSeconds: policy.SampleIntervalSeconds}
			if resources := secondsSampler.monitorSample(); resources != nil {
				sample.ResourceSnapshot = *resources
			}
			sample.Telemetry = secondsTelemetry.sample(now)
			processes := processResources{names: policy.TrackedResources}
			secondsScanner.scanResources(ctx, "/proc", nil, &processes)
			processes.addTo(&sample)
			reportStorageError(spool.append(sample))
		}
		if minute.After(lastMinute) {
			// Preserve full-minute CPU deltas and the minute cadence of fault/recovery observations.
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
			if policy != nil && policy.TelemetryVersion == 1 || update == nil && spool.wasRecordingTelemetry() {
				sample.Telemetry = telemetrySampler.sample(now)
			} else {
				telemetrySampler = hostTelemetrySampler{}
			}
			if interval == 0 {
				if err := spool.prune(now); err != nil {
					reportStorageError(err)
				} else {
					reportStorageError(spool.append(sample))
				}
			}
			if policy != nil && latest.Load() == update && ctx.Err() == nil {
				live := collectMonitoringLive(ctx, policy, &scanner, resources)
				live.Telemetry = sample.Telemetry
				if time.Since(now) < monitoringLiveTTL-monitoringSendTime && latest.Load() == update && ctx.Err() == nil {
					// Live process/probe data is never written to disk or retried as a later observation.
					_ = app.sendMonitoring(ctx, id, client.MonitoringReport{ID: newMonitoringID(), Samples: []client.MonitoringSample{}, Live: &live})
				}
			}
		}
		if policy == nil || latest.Load() != update || ctx.Err() != nil {
			continue
		}
		batches, err := spool.pendingForPolicy(time.Now(), interval > 0)
		if err != nil {
			reportStorageError(err)
			continue
		}
		sent := 0
		for _, batch := range batches {
			if sent == monitoringMaxSends || interval > 0 && time.Until(next) <= 250*time.Millisecond {
				break
			}
			sent++
			if ctx.Err() != nil || latest.Load() != update {
				break
			}
			if err := spool.send(batch, func(report client.MonitoringReport) error {
				if interval == 0 {
					return app.sendMonitoring(ctx, id, report.ForMonitoringPolicy(policy))
				}
				sendCtx, cancel := context.WithDeadline(ctx, next)
				defer cancel()
				return app.sendMonitoring(sendCtx, id, report.ForMonitoringPolicy(policy))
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
