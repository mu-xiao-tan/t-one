package update

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

const (
	Updating     = "updating"
	PendingStart = "pendingStart"
	Succeeded    = "succeeded"
	RolledBack   = "rolledBack"
	Failed       = "failed"

	phaseSwitching = "switching"
	phaseRollback  = "rollback"
	phasePending   = "pending"
	phaseTerminal  = "terminal"
	serviceTimeout = 90 * time.Second
)

// Service contains fixed, local service-manager operations. Restart starts an
// inactive service. Health must verify that the expected version is the live
// managed process and locally ready. Stop must confirm the service is stopped.
type Service struct {
	Running func(context.Context) (bool, error)
	Restart func(context.Context) error
	Stop    func(context.Context) error
	Health  func(context.Context, string) error
	// SCM 需先停止旧进程，再将服务路径切到同一事务选定的版本。
	StopBeforeSwitch bool
	Select           func(string) error
}

// Controller manages a trusted installation root and its versioned executables.
// Run it with administrative privileges, independently of the selected binary.
// Report acknowledges updating before a remote request may activate; outcome
// reports are durable and retried by Recover. It must tolerate duplicate calls.
type Controller struct {
	Root     string
	Store    Store
	Identity Identity
	Service  Service
	Report   func(context.Context, Result) error
}

type Request struct {
	ID      string // empty for a purely local update
	Version string // empty resolves the latest stable release; preview always requires a target
}

type Result struct {
	ID      string `json:"id"`
	Version string `json:"version"`
	Status  string `json:"status"`
	Message string `json:"message,omitempty"`
}

type journal struct {
	Phase      string `json:"phase"`
	Result     Result `json:"result"`
	Previous   string `json:"previous,omitempty"`
	WasRunning bool   `json:"wasRunning,omitempty"`
	Reported   bool   `json:"reported,omitempty"`
}

func (j journal) valid() bool {
	if !(stableVersion(j.Result.Version) || previewVersion(j.Result.Version)) || !requestID(j.Result.ID) || len(j.Result.Message) > 1024 {
		return false
	}
	if previewVersion(j.Result.Version) && j.Previous != "" && !previewVersion(j.Previous) {
		return false
	}
	switch j.Phase {
	case phaseSwitching, phaseRollback:
		return installedVersion(j.Previous) && compareVersion(j.Result.Version, j.Previous) > 0 && j.Result.Status == Updating && !j.Reported
	case phasePending:
		return installedVersion(j.Previous) && compareVersion(j.Result.Version, j.Previous) > 0 && j.Result.Status == PendingStart && !j.WasRunning
	case phaseTerminal:
		return j.Previous == "" && !j.WasRunning && (j.Result.Status == Succeeded || j.Result.Status == RolledBack || j.Result.Status == Failed)
	default:
		return false
	}
}

func requestID(s string) bool {
	return len(s) <= 128 && strings.IndexFunc(s, func(r rune) bool { return r < '!' || r > '~' }) < 0
}

// Check verifies a newer release's signed manifest without downloading its
// archive, changing service state or activating a version. Empty success means
// no newer release. An explicit downgrade is rejected.
func (c Controller) Check(ctx context.Context, target string) (string, error) {
	l, err := openLayout(c.Root)
	if err != nil {
		return "", err
	}
	lock, err := l.lock()
	if err != nil {
		return "", err
	}
	defer lock.Close()
	current, err := l.current()
	if err != nil {
		return "", err
	}
	_, version, err := c.selectRelease(ctx, target, current)
	if err != nil || version == "" {
		return "", err
	}
	return version, nil
}

// Apply installs and validates an update, or stages it as pendingStart if the
// service was stopped. It never downloads a lower/equal version and suppresses
// repeat automatic attempts for the most recent failed target. A manual request
// (empty ID) may retry a failed target after local investigation.
func (c Controller) Apply(ctx context.Context, req Request) (Result, error) {
	if !requestID(req.ID) || (req.ID != "" && req.Version == "") || c.validateTarget(req.Version) != nil {
		return Result{}, errors.New("invalid Agent update request")
	}
	return c.withLock(func(l layout, j *journal) (Result, error) {
		if j.Phase != "" {
			result, err := c.recover(ctx, l, j, false)
			if err != nil {
				return result, err
			}
			if j.Phase == phasePending {
				if req.ID != "" && j.Result.ID == req.ID && j.Result.Version == req.Version {
					return j.Result, nil
				}
				return j.Result, errors.New("Agent update is awaiting explicit startup validation")
			}
			if req.ID != "" && j.Result.ID == req.ID {
				if j.Result.Version != req.Version {
					return Result{}, errors.New("Agent update request ID is bound to another version")
				}
				return j.Result, outcomeError(j.Result)
			}
			if req.ID != "" && j.Result.Version == req.Version && outcomeError(j.Result) != nil {
				return c.fail(ctx, l, j, req, "automatic reinstallation of this failed version is suppressed", errors.New("automatic reinstallation of this failed Agent version is suppressed"))
			}
		}
		current, err := l.current()
		if err != nil {
			return Result{}, err
		}
		s, version, err := c.selectRelease(ctx, req.Version, current)
		if err != nil {
			return c.fail(ctx, l, j, req, "release verification or compatibility check failed", err)
		}
		if version == "" {
			if req.ID == "" {
				return Result{}, nil
			}
			if err := c.alreadyRunning(ctx, req.Version); err != nil {
				return c.fail(ctx, l, j, req, "target version is installed but not running and ready", err)
			}
			*j = journal{Result: Result{ID: req.ID, Version: req.Version}}
			return c.complete(ctx, l, j, Succeeded, "")
		}
		req.Version = version
		if err := c.serviceAvailable(); err != nil {
			return c.fail(ctx, l, j, req, "local service controls are unavailable", err)
		}
		if err := s.store.stage(ctx, l, version, s.release); err != nil {
			return c.fail(ctx, l, j, req, "release download or staging failed", err)
		}
		if err := ctx.Err(); err != nil {
			return Result{}, err
		}
		stateCtx, cancel := context.WithTimeout(ctx, serviceTimeout)
		running, err := c.Service.Running(stateCtx)
		cancel()
		if err != nil {
			return c.fail(ctx, l, j, req, "could not determine the local service state", err)
		}
		next := journal{
			Phase: phaseSwitching, Previous: current, WasRunning: running,
			Result: Result{ID: req.ID, Version: version, Status: Updating},
		}
		if err := c.report(ctx, next.Result); err != nil {
			return next.Result, err
		}
		*j = next
		if err := l.save(j); err != nil {
			return j.Result, err
		}
		if running && c.Service.StopBeforeSwitch {
			stopCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), serviceTimeout)
			err := c.Service.Stop(stopCtx)
			cancel()
			if err != nil {
				return c.abort(ctx, l, j, err)
			}
		}
		if err := c.switchTo(l, version); err != nil {
			return c.abort(ctx, l, j, err)
		}
		if !running {
			j.Phase, j.Result.Status = phasePending, PendingStart
			if err := l.save(j); err != nil {
				return c.abort(ctx, l, j, err)
			}
			return j.Result, c.deliver(ctx, l, j)
		}
		return c.activate(ctx, l, j)
	})
}

type selectedRelease struct {
	store   releaseStore
	release release
}

func (c Controller) validateTarget(target string) error {
	if c.Store.PreviewURL != "" {
		if !previewVersion(target) {
			return errors.New("preview update requires an explicit X.Y.Z-rc.N target (N ≥ 1)")
		}
	} else if target != "" && !stableVersion(target) {
		return errors.New("update target must be a stable SemVer version")
	}
	return nil
}

func (c Controller) selectRelease(ctx context.Context, target, current string) (selectedRelease, string, error) {
	if err := c.validateTarget(target); err != nil {
		return selectedRelease{}, "", err
	}
	if c.Store.PreviewURL != "" && !previewVersion(current) {
		return selectedRelease{}, "", errors.New("preview update requires an installed preview RC")
	}
	if target != "" {
		if compareVersion(target, current) < 0 {
			return selectedRelease{}, "", errors.New("Agent downgrade is not permitted")
		}
		if target == current {
			return selectedRelease{}, "", nil
		}
	}
	store, err := c.Store.open()
	if err != nil {
		return selectedRelease{}, "", err
	}
	version, err := store.resolve(ctx, target)
	if err != nil {
		return selectedRelease{}, "", err
	}
	if compareVersion(version, current) <= 0 {
		return selectedRelease{}, "", nil
	}
	rel, err := store.verify(ctx, version, c.Identity)
	return selectedRelease{store: store, release: rel}, version, err
}

func (c Controller) withLock(work func(layout, *journal) (Result, error)) (Result, error) {
	l, err := openLayout(c.Root)
	if err != nil {
		return Result{}, err
	}
	lock, err := l.lock()
	if err != nil {
		return Result{}, err
	}
	defer lock.Close()
	if err := l.cleanup(); err != nil {
		return Result{}, err
	}
	j, err := l.load()
	if err != nil {
		return Result{}, err
	}
	if j.Phase != "" && previewVersion(j.Result.Version) != (c.Store.PreviewURL != "") {
		return Result{}, errors.New("Agent update journal belongs to a different release channel")
	}
	return work(l, &j)
}

// Recover rolls back interrupted switches and retries unacknowledged reports.
// Pending installations remain stopped; if the service was started outside the
// CLI and is running, Recover validates the live version before settling it.
func (c Controller) Recover(ctx context.Context) (Result, error) {
	return c.withLock(func(l layout, j *journal) (Result, error) {
		return c.recover(ctx, l, j, true)
	})
}

// Start runs the fixed restart hook under the update lock. A pending target is
// validated; on failure its predecessor is restored and left stopped.
func (c Controller) Start(ctx context.Context) (Result, error) {
	return c.withLock(func(l layout, j *journal) (Result, error) {
		if err := c.serviceAvailable(); err != nil {
			return Result{}, err
		}
		if j.Phase == phaseSwitching || j.Phase == phaseRollback {
			return c.recover(ctx, l, j, false)
		}
		if j.Phase == phasePending {
			if err := c.validateCurrent(l, j.Result.Version); err != nil {
				return c.abort(ctx, l, j, err)
			}
			j.Phase, j.Result.Status, j.Reported = phaseSwitching, Updating, false
			if err := l.save(j); err != nil {
				return j.Result, err
			}
			return c.activate(ctx, l, j)
		}
		if _, err := l.current(); err != nil {
			return Result{}, err
		}
		opCtx, cancel := context.WithTimeout(ctx, serviceTimeout)
		defer cancel()
		return Result{}, c.Service.Restart(opCtx)
	})
}

func (c Controller) recover(ctx context.Context, l layout, j *journal, observePending bool) (Result, error) {
	switch j.Phase {
	case phaseSwitching, phaseRollback:
		return c.abort(ctx, l, j, errors.New("previous Agent update was interrupted"))
	case phasePending:
		if err := c.validateCurrent(l, j.Result.Version); err != nil {
			return c.abort(ctx, l, j, err)
		}
		if observePending {
			if err := c.serviceAvailable(); err != nil {
				return j.Result, err
			}
			opCtx, cancel := context.WithTimeout(ctx, serviceTimeout)
			defer cancel()
			running, err := c.Service.Running(opCtx)
			if err != nil {
				return j.Result, err
			}
			if running {
				if err := c.Service.Health(opCtx, j.Result.Version); err != nil {
					return c.abort(ctx, l, j, err)
				}
				return c.complete(ctx, l, j, Succeeded, "")
			}
		}
		fallthrough
	case phaseTerminal:
		return j.Result, c.deliver(ctx, l, j)
	default:
		return Result{}, nil
	}
}

func (c Controller) activate(ctx context.Context, l layout, j *journal) (Result, error) {
	opCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), serviceTimeout)
	defer cancel()
	if err := c.Service.Restart(opCtx); err != nil {
		return c.abort(ctx, l, j, err)
	}
	if err := c.Service.Health(opCtx, j.Result.Version); err != nil {
		return c.abort(ctx, l, j, err)
	}
	return c.complete(ctx, l, j, Succeeded, "")
}

func (c Controller) abort(ctx context.Context, l layout, j *journal, cause error) (Result, error) {
	if err := c.serviceAvailable(); err != nil {
		return rollbackFailure(j, cause, err)
	}
	current, err := l.currentLink()
	if err != nil || (current != j.Previous && current != j.Result.Version) {
		return rollbackFailure(j, cause, errors.New("current Agent version disagrees with recovery journal"))
	}
	j.Phase, j.Result.Status, j.Reported = phaseRollback, Updating, false
	if err := l.save(j); err != nil {
		return rollbackFailure(j, cause, err)
	}
	if err := l.validateVersion(j.Previous); err != nil {
		return rollbackFailure(j, cause, err)
	}
	opCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), serviceTimeout)
	defer cancel()
	if !j.WasRunning || c.Service.StopBeforeSwitch {
		if err := c.Service.Stop(opCtx); err != nil {
			return rollbackFailure(j, cause, err)
		}
	}
	if err := c.switchTo(l, j.Previous); err != nil {
		return rollbackFailure(j, cause, err)
	}
	if j.WasRunning {
		if err := c.Service.Restart(opCtx); err != nil {
			return rollbackFailure(j, cause, err)
		}
		if err := c.Service.Health(opCtx, j.Previous); err != nil {
			return rollbackFailure(j, cause, err)
		}
	}
	result, err := c.complete(ctx, l, j, RolledBack, "update did not complete; previous version restored")
	return result, errors.Join(fmt.Errorf("Agent update rolled back: %w", cause), err)
}

func (c Controller) switchTo(l layout, version string) error {
	if err := l.switchTo(version); err != nil {
		return err
	}
	if c.Service.Select != nil {
		return c.Service.Select(version)
	}
	return nil
}

func rollbackFailure(j *journal, cause, failure error) (Result, error) {
	result := j.Result
	result.Status, result.Message = Failed, "rollback incomplete; recovery will retry"
	return result, errors.Join(cause, fmt.Errorf("Agent rollback incomplete: %w", failure))
}

func (c Controller) validateCurrent(l layout, expected string) error {
	current, err := l.current()
	if err != nil {
		return err
	}
	if current != expected {
		return errors.New("installed Agent version disagrees with pending update")
	}
	return nil
}

func (c Controller) serviceAvailable() error {
	if c.Service.Running == nil || c.Service.Restart == nil || c.Service.Stop == nil || c.Service.Health == nil {
		return errors.New("Agent updater has no complete service controls")
	}
	return nil
}

func (c Controller) alreadyRunning(ctx context.Context, version string) error {
	if err := c.serviceAvailable(); err != nil {
		return err
	}
	opCtx, cancel := context.WithTimeout(ctx, serviceTimeout)
	defer cancel()
	running, err := c.Service.Running(opCtx)
	if err != nil {
		return err
	}
	if !running {
		return errors.New("installed Agent is stopped")
	}
	return c.Service.Health(opCtx, version)
}

func (c Controller) fail(ctx context.Context, l layout, j *journal, req Request, message string, cause error) (Result, error) {
	result := Result{ID: req.ID, Version: req.Version, Status: Failed, Message: message}
	if req.ID == "" {
		return result, cause
	}
	*j = journal{Phase: phaseTerminal, Result: result}
	return result, errors.Join(cause, c.saveAndReport(ctx, l, j))
}

func (c Controller) complete(ctx context.Context, l layout, j *journal, status, message string) (Result, error) {
	*j = journal{Phase: phaseTerminal, Result: Result{ID: j.Result.ID, Version: j.Result.Version, Status: status, Message: message}}
	return j.Result, c.saveAndReport(ctx, l, j)
}

func (c Controller) saveAndReport(ctx context.Context, l layout, j *journal) error {
	if err := l.save(j); err != nil {
		return err
	}
	return c.deliver(ctx, l, j)
}

func (c Controller) deliver(ctx context.Context, l layout, j *journal) error {
	if j.Reported || j.Result.ID == "" {
		return nil
	}
	if err := c.report(ctx, j.Result); err != nil {
		return err
	}
	j.Reported = true
	return l.save(j)
}

func (c Controller) report(ctx context.Context, result Result) error {
	if result.ID == "" {
		return nil
	}
	if c.Report == nil {
		return errors.New("Agent update request has no result reporting hook")
	}
	reportCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if err := c.Report(reportCtx, result); err != nil {
		return fmt.Errorf("could not report Agent update %s: %w", result.Status, err)
	}
	return nil
}

func outcomeError(result Result) error {
	if result.Status == Failed || result.Status == RolledBack {
		return errors.New(result.Message)
	}
	return nil
}
