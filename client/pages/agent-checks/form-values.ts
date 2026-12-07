import { targetLabel, type Check, type CheckKind, type CheckTarget, type CheckValues } from './model.js';

export interface CheckDraft {
  label: string; kind: CheckKind; scheme: 'http' | 'https'; host: string; port: string; path: string; name: string;
  match?: 'commandName';
  legacyAuthority?: string;
  statusMin: string; statusMax: string; interval: string; timeout: string; enabled: boolean; serverIds: string[];
}

const initial: CheckDraft = {
  label: '', kind: 'http', scheme: 'https', host: '', port: '443', path: '/', name: '', statusMin: '200', statusMax: '299',
  interval: '60', timeout: '4', enabled: true, serverIds: [],
};

export function targetFields(target: CheckTarget): Partial<CheckDraft> {
  if (target.kind === 'process') return { kind: 'process', name: target.name, match: target.match, legacyAuthority: undefined };
  const { host, port } = target;
  if (target.kind === 'tcp') return { kind: 'tcp', host, port: String(port), legacyAuthority: undefined };
  return { kind: 'http', host, port: String(port), scheme: target.scheme, path: target.path, statusMin: String(target.statusMin),
    statusMax: String(target.statusMax), legacyAuthority: target.legacyAuthority };
}

export function checkDraft(check?: Check): CheckDraft {
  if (!check) return initial;
  return { ...initial, ...targetFields(check.target), label: check.label, interval: String(check.intervalSeconds), timeout: String(check.timeoutSeconds),
    enabled: check.enabled, serverIds: check.recipients.map(({ id }) => id).sort() };
}

export function checkValues(draft: CheckDraft): CheckValues {
  const host = draft.host.trim().toLowerCase();
  const port = Number(draft.port);
  const legacyAuthority = draft.legacyAuthority && draft.scheme === 'https' && port === 443 &&
    [host, `${host}:443`].includes(draft.legacyAuthority.toLowerCase()) ? draft.legacyAuthority : undefined;
  const target: CheckTarget = draft.kind === 'process' ? { kind: 'process', name: draft.name.trim(), ...(draft.match && { match: draft.match }) }
    : draft.kind === 'tcp' ? { kind: 'tcp', host, port }
      : { kind: 'http', host, port, scheme: draft.scheme, path: draft.path, statusMin: Number(draft.statusMin), statusMax: Number(draft.statusMax),
        ...(legacyAuthority && { legacyAuthority }) };
  return { label: draft.label.trim(), target, intervalSeconds: Number(draft.interval), timeoutSeconds: Number(draft.timeout), enabled: draft.enabled, serverIds: draft.serverIds };
}

export function legacyOptionLabel(label: string, target: CheckTarget) {
  const destination = targetLabel(target);
  return label === destination ? label : `${label} · ${destination}`;
}
