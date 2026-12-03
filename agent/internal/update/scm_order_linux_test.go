package update_test

import (
	"context"
	"errors"
	"reflect"
	"testing"

	"github.com/mu-xiao-tan/t-one/agent/internal/update"
)

func TestSCMSelectionStopsRunningImageBeforeSwitchAndRestoresIt(t *testing.T) {
	f := newFixture(t, true, nil, nil)
	f.broken = target
	var events []string
	selected := old
	stop, restart := f.ctl.Service.Stop, f.ctl.Service.Restart
	f.ctl.Service.StopBeforeSwitch = true
	f.ctl.Service.Stop = func(ctx context.Context) error {
		events = append(events, "stop "+f.live)
		return stop(ctx)
	}
	f.ctl.Service.Select = func(version string) error {
		if f.running || f.current(t) != version {
			return errors.New("SCM path changed before stop or before writing selection")
		}
		events = append(events, "select "+version)
		selected = version
		return nil
	}
	f.ctl.Service.Restart = func(ctx context.Context) error {
		if f.current(t) != selected {
			return errors.New("SCM restarts a stale image")
		}
		events = append(events, "start "+selected)
		return restart(ctx)
	}
	result, err := f.ctl.Apply(context.Background(), request)
	want := []string{"stop " + old, "select " + target, "start " + target, "stop " + target, "select " + old, "start " + old}
	if err == nil || result.Status != update.RolledBack || f.live != old || !reflect.DeepEqual(events, want) {
		t.Fatalf("rollback = %v, %v; live=%s events=%v", result, err, f.live, events)
	}
}

func TestSCMSelectsPendingImageWithoutStartingIt(t *testing.T) {
	f := newFixture(t, false, nil, nil)
	selected := old
	f.ctl.Service.StopBeforeSwitch = true
	f.ctl.Service.Select = func(version string) error { selected = version; return nil }
	ctx := context.Background()
	result, err := f.ctl.Apply(ctx, request)
	if err != nil || result.Status != update.PendingStart || selected != target || f.running {
		t.Fatalf("pending update = %v, %v; selected=%s running=%v", result, err, selected, f.running)
	}
	result, err = f.ctl.Start(ctx)
	if err != nil || result.Status != update.Succeeded || f.live != selected || f.live != target {
		t.Fatalf("explicit start = %v, %v; selected=%s live=%s", result, err, selected, f.live)
	}
}
