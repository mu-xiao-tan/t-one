package main

import (
	"testing"
	"time"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

func TestNamedProcessResourcesAggregateInstancesWithoutInventingMeasurements(t *testing.T) {
	resources := processResources{names: []string{"worker", "absent", "warming"}, complete: true}
	resources.observe("worker", 10, true, 1_024, true)
	resources.observe("worker", 15, true, 2_048, true)
	resources.observe("warming", 0, false, 100, true)
	resources.observe("untracked", 80, true, 512, true)
	var sample client.MonitoringSample
	resources.addTo(&sample)
	if sample.ProcessCount == nil || *sample.ProcessCount != 4 || len(sample.ProcessResources) != 2 {
		t.Fatalf("expected four processes and only two measured, opted-in names: %+v", sample)
	}
	worker, warming := sample.ProcessResources[0], sample.ProcessResources[1]
	if worker.Name != "worker" || worker.CPUPercent == nil || *worker.CPUPercent != 25 || worker.RSSBytes == nil || *worker.RSSBytes != 3_072 {
		t.Fatalf("worker totals must include both instances: %+v", worker)
	}
	if warming.Name != "warming" || warming.CPUPercent != nil || warming.RSSBytes == nil || *warming.RSSBytes != 100 {
		t.Fatalf("first CPU observation is missing, not 0: %+v", warming)
	}
	resources.complete = false
	sample = client.MonitoringSample{}
	resources.addTo(&sample)
	if sample.ProcessCount != nil || len(sample.ProcessResources) != 0 {
		t.Fatal("partial process scans may not report complete totals")
	}
}

func TestSecondCadenceCounterRatesDoNotFillSkippedSamples(t *testing.T) {
	sampler := hostTelemetrySampler{cadence: 10 * time.Second}
	start := time.Unix(1_800_000_000, 0)
	row := interfaceReading{HostDimension: client.HostDimension{ID: "0123456789abcdef", Name: "eth0"}}
	row.firstOK = true
	first := sampler.update(start, nil, nil, []interfaceReading{row}, nil)
	if first.Interfaces[0].RXBytesPerSecond != nil {
		t.Fatal("first sample unexpectedly has a rate")
	}
	row.first = 100
	next := sampler.update(start.Add(10*time.Second), nil, nil, []interfaceReading{row}, nil)
	if rate := next.Interfaces[0].RXBytesPerSecond; rate == nil || *rate != 10 {
		t.Fatalf("expected 10 bytes/s from the second-level delta: %+v", next.Interfaces[0])
	}
	row.first = 300
	gap := sampler.update(start.Add(30*time.Second), nil, nil, []interfaceReading{row}, nil)
	if gap.Interfaces[0].RXBytesPerSecond != nil || gap.Interfaces[0].RXBytes == nil || *gap.Interfaces[0].RXBytes != 300 {
		t.Fatalf("only a raw counter is available after a skipped interval: %+v", gap.Interfaces[0])
	}
}
