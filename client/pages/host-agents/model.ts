import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useEffect } from 'react';
import { useListData } from '#hooks/use-list-data';

export const hostAgentApi = 'hostAgents';
export const hostAgentResourceId = 'infraBook.hostAgents';
export const hostAgentSettingsPath = '/settings/host-agents';

export type AgentConnection = 'unbound' | 'pending' | 'online' | 'offline' | 'revoked';
export type AgentUpdateStatus = 'waiting' | 'updating' | 'pendingStart' | 'succeeded' | 'rolledBack' | 'failed' | 'paused' | 'unknown';

export interface AgentSummary {
  readonly state: AgentConnection;
  readonly version: string | null;
  readonly lastSeen: string | null;
  readonly canUpdate?: boolean;
  readonly previewUpdates?: boolean;
}

export interface AgentUpdate {
  readonly id: string;
  readonly version: string;
  readonly status: AgentUpdateStatus;
  readonly updatedAt: string;
  readonly enabled: boolean;
  readonly waveId?: string | null;
}

export interface AgentConfiguration {
  readonly revision: number;
  readonly intervalSeconds: number | null;
  readonly defaultIntervalSeconds?: number | null;
  readonly appliedRevision: number | null;
  readonly effectiveIntervalSeconds: number | null;
}

export interface HostAgent extends AgentSummary {
  readonly serverId: string;
  readonly inviteExpiresAt: string | null;
  readonly os: string | null;
  readonly arch: string | null;
  readonly build: string | null;
  readonly config: AgentConfiguration;
  readonly manualUpdate?: boolean;
  readonly update: AgentUpdate | null;
  readonly monitoringSupported?: boolean;
  readonly inventoryProfileReportedAt?: string | null;
  readonly resourceSnapshot?: {
    readonly cpuPercent: number | null;
    readonly memoryPercent: number | null;
    readonly rootDiskPercent: number | null;
    readonly reportedAt: string;
    readonly stale: boolean;
  } | null;
  readonly capabilities: Readonly<Record<'bind' | 'configure' | 'update' | 'history', boolean>>;
}

export interface AgentInvitation {
  readonly token: string;
  readonly expiresAt: string;
}

export type AgentHistoryEntry = {
  readonly id: string;
  readonly kind: 'binding' | 'config' | 'update';
  readonly action: 'invite' | 'enroll' | 'revoke' | 'replaceInvite' | 'configure' | 'assign' | 'pause' | 'follow' | 'updating' | 'pendingStart' | 'succeeded' | 'rolledBack' | 'failed';
  readonly at: string;
  readonly actorId: string | null;
  readonly version: string | null;
  readonly revision: number | null;
  readonly intervalSeconds: number | null;
  readonly recordId: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly waveId?: string | null;
};

export type AgentHistory<Row = AgentHistoryEntry> = {
  readonly data: readonly Row[];
  readonly meta: { readonly page: number; readonly pageSize: number; readonly total: number };
};

export type WithData<T> = { readonly data: T };

export function hostAgentPath(id: string) {
  return `${hostAgentApi}/${encodeURIComponent(id)}`;
}

export function useAgentSummaries(ids: readonly string[], active: boolean) {
  const identity = useAuthorizationRevision();
  const path = `${hostAgentApi}?${new URLSearchParams({ serverIds: ids.join(',') })}`;
  const enabled = active && ids.length > 0;
  const read = useListData<WithData<Readonly<Partial<Record<string, AgentSummary>>>>>(path, { active: enabled, identity, scopes: [hostAgentApi] });
  useAgentRefresh(enabled, read.reload, 30_000);
  return read;
}

// Only visible tabs need a current heartbeat snapshot; the server decides its status.
export function useAgentRefresh(active: boolean, reload: () => void, interval: number) {
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState !== 'hidden') reload();
    };
    document.addEventListener('visibilitychange', refresh);
    const timer = window.setInterval(refresh, interval);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [active, reload, interval]);
}

export function runningBinding(agent: AgentSummary) {
  return agent.state === 'pending' || agent.state === 'online' || agent.state === 'offline';
}
