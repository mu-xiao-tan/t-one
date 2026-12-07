import { createHash, randomBytes } from 'node:crypto';
import { ApiError } from '@nocobase/app-server/router';
import type { DatabaseConnection, RepositoryRecord } from '@nocobase/db';
import type { InventoryProfile } from './host-agent-inventory.js';
import { bindingCollection, type DeviceResult, type UpdateStatus } from './host-agent-lifecycles.js';

export const targetCollection = 'infraHostAgentTargets';
export const auditCollection = 'infraHostAgentAudit';
export const inviteLifetimeMs = 15 * 60_000;
export const defaultIntervalSeconds = 30;
export const maxConfigRevision = 2_147_483_647;

export const reportedVersionPattern = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
export const invitePattern = /^tai_[A-Za-z0-9_-]{43}$/;
export const credentialPattern = /^tad_[A-Za-z0-9_-]{43}$/;

export function secret(prefix: 'tai' | 'tad'): string {
  return `${prefix}_${randomBytes(32).toString('base64url')}`;
}

export function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function agentError(status: ConstructorParameters<typeof ApiError>[0]['status'], reason: string, message: string): ApiError {
  return new ApiError({ status, reason, domain: 'hostAgents', message });
}

export function invalidCredential(): ApiError {
  return agentError('UNAUTHENTICATED', 'HOST_AGENT_INVALID_CREDENTIAL', 'A valid host Agent credential is required.');
}

export type Target = RepositoryRecord & {
  serverId: string;
  bindingId: string | null;
  updateId: string | null;
  revision: number;
  intervalSeconds: number | null;
  manualUpdate: boolean | null;
  mutationVersion: number;
};

export type Binding = RepositoryRecord & {
  id: string;
  serverId: string;
  inviteExpiresAt: string;
  status: 'invited' | 'active' | 'revoked' | 'replaced';
  lifecycleVersion: number;
  lastSeen: string | null;
  version: string | null;
  os: string | null;
  arch: string | null;
  build: string | null;
  appliedRevision: number | null;
  effectiveIntervalSeconds: number | null;
  previewUpdates: boolean;
  resourceCpuPercent: number | null;
  resourceMemoryPercent: number | null;
  resourceRootDiskPercent: number | null;
  resourceReportedAt: string | null;
  resourceExpiresAt: string | null;
  inventoryProfileReportedAt: string | null;
};

export type Update = RepositoryRecord & {
  id: string;
  serverId: string;
  bindingId: string;
  waveId: string | null;
  version: string;
  enabled: boolean;
  status: UpdateStatus;
  statusChangedAt: string;
  lifecycleVersion: number;
};

export type Heartbeat = {
  version: string;
  os: 'linux' | 'windows';
  arch: 'amd64';
  build: 'standard' | 'compat';
  appliedRevision: number;
  intervalSeconds: number;
  previewUpdates?: boolean;
  monitoringSeconds?: true;
  inventoryProfile?: InventoryProfile;
  resourceSnapshot?: {
    cpuPercent: number | null;
    memoryPercent: number | null;
    rootDiskPercent: number | null;
  };
};

export type ResultReport = { id: string; version: string; status: DeviceResult; message?: string };

export const states = ['unbound', 'pending', 'online', 'offline', 'revoked'] as const;
export type Summary = { state: (typeof states)[number]; version: string | null; lastSeen: string | null; previewUpdates: boolean };
export type AuditAction = 'invite' | 'enroll' | 'revoke' | 'replaceInvite' | 'configure' | 'assign' | 'pause' | 'follow' | DeviceResult;
export type Audit = RepositoryRecord & {
  id: string | number | bigint;
  serverId: string;
  recordId: string | null;
  waveId: string | null;
  kind: 'binding' | 'config' | 'update';
  action: AuditAction;
  from: string | null;
  to: string | null;
  actorId: string;
  at: string;
  version: string | null;
  revision: number | null;
  intervalSeconds: number | null;
};

export function summarize(binding: (Pick<Binding, 'status' | 'version' | 'lastSeen' | 'effectiveIntervalSeconds'> & Partial<Pick<Binding, 'previewUpdates'>>) | undefined, now: number): Summary {
  const { lastSeen = null, version = null } = binding ?? {};
  const state = binding?.status === 'revoked' ? 'revoked' : binding?.status !== 'active' ? 'unbound' : lastSeen === null ? 'pending'
    : now - Date.parse(lastSeen) < 3_000 * (binding.effectiveIntervalSeconds ?? defaultIntervalSeconds) ? 'online' : 'offline';
  return { state, version, lastSeen, previewUpdates: binding?.status === 'active' && binding.previewUpdates === true };
}

export async function assertNoActiveHostAgents(connection: DatabaseConnection, serverIds: readonly string[]): Promise<void> {
  if (serverIds.length && await connection.query.selectFrom(bindingCollection)
    .where('activeServerId', 'in', serverIds).exists()) {
    throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_REVOKE_REQUIRED', 'Revoke the active host Agent binding before deleting the server.');
  }
}
