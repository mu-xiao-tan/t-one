package main

import (
	"context"
	"net"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/mu-xiao-tan/t-one/agent/internal/client"
)

const checkRefreshInterval = 15 * time.Second

func (app application) runAgentChecks(ctx context.Context, id identity) {
	type worker struct {
		assignment client.CheckAssignment
		stop       context.CancelFunc
		done       chan struct{}
	}
	workers := make(map[string]worker)
	var running sync.WaitGroup
	defer running.Wait()
	workerCtx, stop := context.WithCancel(ctx)
	defer stop()
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		pollCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		assignments, err := app.transport.CheckAssignments(pollCtx, id.Server, id.Credential)
		cancel()
		if err != nil || !validCheckAssignments(assignments) {
			// 旧服务端返回 404/405；失去新配置时也不继续按缓存执行。
			assignments = nil
		}
		nextRefresh := checkRefreshInterval
		if len(assignments) == 0 {
			nextRefresh = 30 * time.Second
		}
		for key, current := range workers {
			if current.stop != nil && slices.Contains(assignments, current.assignment) {
				continue
			}
			if current.stop != nil {
				current.stop()
				current.stop = nil
				workers[key] = current
			}
			// Do not start a replacement until the canceled probe has actually returned.
			select {
			case <-current.done:
				delete(workers, key)
			default:
			}
		}
		for _, assignment := range assignments {
			if _, exists := workers[assignment.ID]; exists {
				continue
			}
			checkCtx, stopCheck := context.WithCancel(workerCtx)
			done := make(chan struct{})
			workers[assignment.ID] = worker{assignment: assignment, stop: stopCheck, done: done}
			running.Go(func() {
				defer close(done)
				app.pollCheck(checkCtx, id, assignment)
			})
		}
		timer.Reset(nextRefresh)
	}
}

func (app application) pollCheck(ctx context.Context, id identity, check client.CheckAssignment) {
	dialer := net.Dialer{}
	if check.Target.LegacyAuthority != "" {
		// Old HTTPS monitoring also limited each address attempt to half of its timeout.
		dialer.Timeout = probeTimeout / 2
	}
	network := probeNetwork{lookup: probeResolver.LookupNetIP, dial: dialer.DialContext}
	var scanner checkProcessScanner
	timer := time.NewTimer(0)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		if ctx.Err() != nil {
			return
		}
		started := time.Now()
		checkCtx, cancel := context.WithTimeout(ctx, time.Duration(check.TimeoutSeconds)*time.Second)
		var outcome string
		var status int
		if check.Target.Kind == "process" {
			found, complete := scanner.present(checkCtx, check.Target.Name, check.Target.Match == "commandName")
			outcome = "incomplete"
			if checkCtx.Err() == nil {
				outcome = checkProcessOutcome(found, complete)
			}
		} else {
			outcome, status = network.runCheck(checkCtx, check.Target)
		}
		cancel()
		if ctx.Err() != nil {
			return
		}
		result := client.CheckResult{
			AssignmentID: check.ID, Revision: check.Revision, ObservationID: newMonitoringID(), Outcome: outcome,
			DurationMS: min(time.Since(started).Milliseconds(), 60_000), HTTPStatus: status,
		}
		reportCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		_ = app.transport.ReportCheck(reportCtx, id.Server, id.Credential, result)
		cancel()
		timer.Reset(time.Duration(check.IntervalSeconds) * time.Second)
	}
}

func checkProcessOutcome(found, complete bool) string {
	if found {
		return "present"
	}
	if !complete {
		return "incomplete"
	}
	return "absent"
}

func validCheckAssignments(assignments []client.CheckAssignment) bool {
	for i, assignment := range assignments {
		minimum := 10
		if assignment.Target.Kind == "process" {
			minimum = 30
		}
		if !checkUUID(assignment.ID) || assignment.Revision < 1 || assignment.Revision > 2_147_483_647 ||
			assignment.IntervalSeconds < minimum || assignment.IntervalSeconds > 3600 || assignment.TimeoutSeconds < 1 || assignment.TimeoutSeconds > 10 ||
			!validCheckTarget(assignment.Target) {
			return false
		}
		for _, other := range assignments[:i] {
			if other.ID == assignment.ID {
				return false
			}
		}
	}
	return true
}

func validCheckTarget(target client.CheckTarget) bool {
	switch target.Kind {
	case "process":
		name := target.Name
		return name != "" && name != "." && name != ".." && len(name) <= 64 && utf8.ValidString(name) &&
			strings.TrimSpace(name) == name && !strings.ContainsAny(name, `\/:*?`) && strings.IndexFunc(name, unicode.IsControl) < 0 &&
			(target.Match == "" || target.Match == "commandName") &&
			target.LegacyAuthority == "" && target.Port == 0 && target.Host == "" && target.Path == "" && target.Scheme == "" && target.StatusMin == 0 && target.StatusMax == 0
	case "http", "tcp":
		return target.Match == "" && validNetworkCheck(target) &&
			(target.LegacyAuthority == "" || target.Kind == "http" && target.Scheme == "https" && target.Port == 443 &&
				(strings.EqualFold(target.LegacyAuthority, target.Host) || strings.EqualFold(target.LegacyAuthority, target.Host+":443")))
	}
	return false
}

func checkUUID(id string) bool {
	if len(id) != 36 || id[14] != '4' || !strings.ContainsRune("89ab", rune(id[19])) {
		return false
	}
	for i := range len(id) {
		c := id[i]
		if i == 8 || i == 13 || i == 18 || i == 23 {
			if c != '-' {
				return false
			}
		} else if !(c >= 'a' && c <= 'f' || c >= '0' && c <= '9') {
			return false
		}
	}
	return true
}
