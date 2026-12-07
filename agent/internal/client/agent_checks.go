package client

import (
	"context"
	"fmt"
)

const MaxAgentChecks = 20

type CheckTarget struct {
	Kind            string `json:"kind"`
	Scheme          string `json:"scheme"`
	Host            string `json:"host"`
	Port            uint16 `json:"port"`
	Path            string `json:"path"`
	StatusMin       int    `json:"statusMin"`
	StatusMax       int    `json:"statusMax"`
	Name            string `json:"name"`
	Match           string `json:"match,omitempty"`
	LegacyAuthority string `json:"legacyAuthority,omitempty"`
}

type CheckAssignment struct {
	ID               string      `json:"id"`
	Revision         int         `json:"revision"`
	IntervalSeconds int         `json:"intervalSeconds"`
	TimeoutSeconds   int         `json:"timeoutSeconds"`
	Target           CheckTarget `json:"target"`
}

type CheckResult struct {
	AssignmentID  string `json:"assignmentId"`
	Revision      int    `json:"revision"`
	ObservationID string `json:"observationId"`
	Outcome       string `json:"outcome"`
	DurationMS    int64  `json:"durationMs"`
	HTTPStatus    int    `json:"httpStatus,omitempty"`
}

func (t *Transport) CheckAssignments(ctx context.Context, server, credential string) ([]CheckAssignment, error) {
	data, err := postWithStatus[struct {
		Checks []CheckAssignment `json:"checks"`
	}](ctx, t, server, "checkAssignments?version=2", credential, struct{}{}, false)
	if err == nil && (data.Checks == nil || len(data.Checks) > MaxAgentChecks) {
		err = fmt.Errorf("天王看板返回了无效的检测分派")
	}
	return data.Checks, err
}

func (t *Transport) ReportCheck(ctx context.Context, server, credential string, result CheckResult) error {
	data, err := postWithStatus[struct {
		OK bool `json:"ok"`
	}](ctx, t, server, "checkResults?version=2", credential, result, false)
	if err == nil && !data.OK {
		err = fmt.Errorf("天王看板未确认检测结果")
	}
	return err
}
