package main

import "context"

type checkProcessScanner struct{ processes processScanner }

func (s *checkProcessScanner) present(ctx context.Context, name string, _ bool) (found, complete bool) {
	complete = s.processes.enumerateWindowsProcesses(ctx, func(p windowsProcess) {
		found = found || p.name == name
	})
	return found, complete
}
