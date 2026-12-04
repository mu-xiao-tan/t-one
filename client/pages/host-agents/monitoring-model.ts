import { ApiClientError } from '@nocobase/app-client';
import { useListData } from '#hooks/use-list-data';
import { hostAgentPath, useAgentRefresh, type WithData } from './model.js';

export type MonitoringDays = 1 | 7 | 30;

export const monitoringMetrics = {
  cpu: 'hostAgents.resources.cpu',
  memory: 'hostAgents.resources.memory',
  disk: 'hostAgents.monitoring.storageUsage',
} as const;

export const monitoringMetricKeys = ['cpu', 'memory', 'disk'] as const;

export type MonitoringMetric = (typeof monitoringMetricKeys)[number];

export interface MonitoringPolicy {
  readonly revision: number;
  readonly processNames: readonly string[];
  readonly probeUrls: readonly string[];
  readonly thresholds: Readonly<Record<MonitoringMetric, number | null>>;
  readonly notify: boolean;
}

export interface MonitoringProcess {
  readonly pid: number;
  readonly name: string;
  readonly cpuPercent: number | null;
  readonly rssBytes: number;
}

type ProcessState = 'running' | 'stopped' | 'unknown';

export interface MonitoringProbe {
  readonly url: string;
  readonly status: number | null;
  readonly durationMs: number | null;
  readonly error: 'unreachable' | 'blocked' | null;
}

export interface MonitoringLive {
  readonly at: number;
  readonly receivedAt: number;
  readonly stale: boolean;
  readonly revision: number;
  readonly resources: {
    readonly cpuPercent: number | null;
    readonly memoryPercent: number | null;
    readonly rootDiskPercent: number | null;
  } | null;
  readonly processes: {
    readonly complete: boolean;
    readonly cpu: readonly MonitoringProcess[];
    readonly memory: readonly MonitoringProcess[];
    readonly tracked: readonly { readonly name: string; readonly state: ProcessState }[];
  };
  readonly probes: readonly MonitoringProbe[];
}

export interface MonitoringAggregate {
  readonly avg: number;
  readonly min: number;
  readonly max: number;
  readonly count: number;
}

export type MonitoringBucket = Readonly<Record<MonitoringMetric, MonitoringAggregate | null>> & {
  readonly at: number;
  readonly spanSeconds: number;
};

export interface MonitoringEvent {
  readonly id: string;
  readonly key: string;
  readonly state: 'fault' | 'recovered';
  readonly at: number;
}

export interface MonitoringData {
  readonly windowEnd: number;
  readonly policy: MonitoringPolicy;
  readonly live: MonitoringLive | null;
  readonly historical: readonly MonitoringBucket[];
  readonly events: readonly MonitoringEvent[];
}

export function useMonitoring(serverId: string, days: MonitoringDays = 1) {
  const scope = `${hostAgentPath(serverId)}/monitoring`;
  const path = `${scope}?days=${days}`;
  const read = useListData<WithData<MonitoringData>>(path, {
    scopes: [scope],
    merge: (current, change) => {
      const result = change.results?.[`${scope}/policy`] as WithData<MonitoringPolicy> | undefined;
      return result && result.data.revision >= current.data.policy.revision
        ? { data: { ...current.data, policy: result.data } }
        : undefined;
    },
  });
  const denied = read.error instanceof ApiClientError && [401, 403, 404].includes(read.error.status);
  useAgentRefresh(!denied, read.reload, 30_000);
  return { ...read, path, data: read.data?.data };
}
