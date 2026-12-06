import { ApiClientError, PendingSubmissionError, useApiClient, useClientApplication, useNavigationGuard, useSubmission } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useAuthorizationRevision, useCan } from '@nocobase/app-plugin-authorization/client';
import { useRef, useState } from 'react';
import { announceDataChange } from '#hooks/use-data-changes';
import { useListData } from '#hooks/use-list-data';
import { hostAgentResourceId, useAgentRefresh } from '../host-agents/model.js';

export const checkApi = 'agentChecks';
export const checkRoot = '/agents/checks';
export const checkKinds = ['http', 'tcp', 'process'] as const;
export type CheckKind = (typeof checkKinds)[number];
export const maxCheckAgents = 50;
export const checkPageSize = 20;

export type CheckTarget =
  | { kind: 'http'; scheme: 'http' | 'https'; host: string; port: number; path: string; statusMin: number; statusMax: number; legacyAuthority?: string }
  | { kind: 'tcp'; host: string; port: number }
  | { kind: 'process'; name: string; match?: 'commandName' };
export type CheckStatus = 'up' | 'down' | 'unknown' | 'partial' | 'unreported' | 'offline' | 'paused';
export interface Observation {
  id: string; revision: number; receivedAt: string; status: 'up' | 'down' | 'unknown'; durationMs: number; httpStatus: number | null;
  outcome: 'reachable' | 'unreachable' | 'blocked' | 'present' | 'absent' | 'incomplete';
}
export interface Candidate { id: string; name: string | null; os: string | null }
export interface CheckRecipient extends Candidate {
  status: CheckStatus; latest: Observation | null; notify: boolean; canConfigure: boolean; retiredLegacyAt: string | null;
  retirement: { legacyKey: string; policyRevision: number } | null;
}
export interface CheckBucket {
  id: string; revision: number; at: string; bucketSeconds: number; success: number; failure: number; unknown: number;
  duration: { avg: number; min: number; max: number };
}
export interface Check {
  id: string; label: string; target: CheckTarget; intervalSeconds: number; timeoutSeconds: number; enabled: boolean;
  revision: number; status: CheckStatus; recipients: CheckRecipient[]; canManage: boolean;
}
export interface CheckValues { label: string; target: CheckTarget; intervalSeconds: number; timeoutSeconds: number; enabled: boolean; serverIds: string[] }
export type CheckWrite = CheckValues | (CheckValues & { expectedRevision: number }) | { enabled: boolean; expectedRevision: number } | { expectedRevision: number };
export interface RetireLegacy { expectedRevision: number; expectedPolicyRevision: number; legacyKey: string }
export interface CheckNotification { expectedRevision: number; notify: boolean }
export interface LegacyCheck { label: string; target: CheckTarget }
export type WithData<T> = { data: T };
export type CheckList<T> = { data: T[]; meta: { total: number; page: number; pageSize: number } };

export function useConfigureChecks() {
  return useCan({ resource: { type: 'composite', id: hostAgentResourceId }, action: 'configure' });
}

export function useCheckRead<T>(path: string, active: boolean, refresh = false) {
  const identity = useAuthorizationRevision();
  const read = useListData<T>(path, { identity, active, scopes: [checkApi] });
  useAgentRefresh(active && refresh && !read.error, read.reload, 30_000);
  return read;
}

export function checkPath(id: string) {
  return `${checkApi}/${encodeURIComponent(id)}`;
}

export function pagedCheckPath(path: string, page: number) {
  return `${path}?${new URLSearchParams({ page: String(page), pageSize: String(checkPageSize) })}`;
}

export function targetLabel(target: CheckTarget) {
  if (target.kind === 'process') return target.name;
  if (target.kind === 'tcp') return `${target.host}:${target.port}`;
  return `${target.scheme}://${target.host}:${target.port}${target.path}`;
}

export function useCheckMutation(id: string | undefined, method: 'POST' | 'PATCH' | 'DELETE', purpose: 'edit' | 'toggle' | 'delete') {
  return useCheckWrite<CheckWrite>(id ? checkPath(id) : checkApi, method, purpose);
}

export function useCheckWrite<T extends CheckWrite | RetireLegacy | CheckNotification>(path: string, method: 'POST' | 'PATCH' | 'DELETE', purpose: string) {
  const api = useApiClient();
  const { runtime } = useClientApplication();
  const { session } = useAuthentication();
  const submission = useSubmission({ scope: `${runtime.basename}:${session?.user.id}:${path}:${purpose}` });
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState<T>();
  const busyRef = useRef(false);
  const beforeClose = () => !busyRef.current;
  useNavigationGuard(beforeClose);
  async function save(snapshot: T) {
    if (busyRef.current || !session) return false;
    busyRef.current = true;
    setError(undefined);
    try {
      const result = await submission.run(snapshot, async (key, signal, input) => {
        setAttempt(input);
        const remove = method === 'DELETE' && 'expectedRevision' in input;
        await api.request<unknown, T>({ path: remove ? `${path}?expectedRevision=${input.expectedRevision}` : path,
          method, ...(!remove && { json: input }), signal, headers: { 'Idempotency-Key': key } });
        return true;
      });
      if (result) announceDataChange({ scopes: purpose === 'retireLegacy' ? [checkApi, 'hostAgents'] : [checkApi] });
      return Boolean(result);
    } catch (failure) {
      setError(failure);
      if (failure instanceof ApiClientError && ['AGENT_CHECK_CHANGED', 'AGENT_CHECK_LEGACY_CHANGED', 'AGENT_CHECK_LEGACY_UNVERIFIED'].includes(failure.reason ?? '')) {
        announceDataChange({ scopes: [checkApi] });
      }
      return false;
    } finally {
      busyRef.current = false;
    }
  }
  return { save, error, busy: submission.submitting, pending: submission.pending, attempt, beforeClose };
}

export function checkError(error: unknown, pending: boolean) {
  if (error instanceof PendingSubmissionError) return 'inventory.errors.originalInput';
  if (error instanceof ApiClientError) {
    if (error.reason === 'OPERATION_EXPIRED') return 'inventory.errors.expired';
    if (error.reason === 'AGENT_CHECK_LIMIT') return 'agentChecks.limit';
    if (error.reason === 'AGENT_CHECK_BINDING_REQUIRED') return 'agentChecks.bindingRequired';
    if (error.reason === 'AGENT_CHECK_LEGACY_UNVERIFIED') return 'agentChecks.retirement.unverified';
    if (error.status === 409) return 'agentChecks.conflict';
    if (error.status === 400) return 'agentChecks.invalid';
    if (error.status === 401) return 'listFeedback.unauthenticated';
    if (error.status === 403) return 'inventory.errors.forbidden';
    if (error.status === 404) return 'inventory.errors.notFound';
  }
  return pending ? 'inventory.errors.uncertain' : 'agentChecks.saveFailed';
}
