import { ApiClientError } from '@nocobase/app-client';
import { useListData } from '#hooks/use-list-data';
import { monitoringRangeQuery, type MonitoringRange, type MonitoringWindow } from '../../../shared/monitoring-window.js';
import { hostAgentPath, useAgentRefresh, type WithData } from './model.js';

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
  readonly trackedResources?: readonly string[];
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
  readonly telemetry?: MonitoringTelemetry;
}

interface TelemetryDimension {
  readonly id: string;
  readonly name: string;
}

export interface MonitoringTelemetry {
  readonly load: { readonly one: number; readonly five: number; readonly fifteen: number } | null;
  readonly volumes: readonly (TelemetryDimension & { readonly totalBytes: number; readonly usedBytes: number })[];
  readonly interfaces: readonly (TelemetryDimension & {
    readonly rxBytes: number | null;
    readonly txBytes: number | null;
    readonly rxBytesPerSecond: number | null;
    readonly txBytesPerSecond: number | null;
    readonly rxLinkBitsPerSecond: number | null;
    readonly txLinkBitsPerSecond: number | null;
  })[];
  readonly diskIo: readonly (TelemetryDimension & { readonly readBytesPerSecond: number | null; readonly writeBytesPerSecond: number | null })[];
}

export interface TelemetryChoice {
  readonly key: string;
  readonly name: string;
}

export interface TelemetryPoint {
  readonly at: number;
  readonly spanSeconds: number;
  readonly metrics: readonly (MonitoringAggregate | null)[];
}

export interface TelemetryHistory {
  readonly choices: readonly TelemetryChoice[];
  readonly points: readonly TelemetryPoint[];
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

export interface MonitoringData extends MonitoringWindow {
  readonly serverNow: number;
  readonly os?: 'linux' | 'windows';
  readonly policy: MonitoringPolicy;
  readonly live: MonitoringLive | null;
  readonly historical: readonly MonitoringBucket[];
  readonly telemetryHistory?: TelemetryHistory;
  readonly events: readonly MonitoringEvent[];
}

export function useMonitoring(serverId: string, range: MonitoringRange = 1, telemetry?: string, active = true) {
  const scope = `${hostAgentPath(serverId)}/monitoring`;
  const query = monitoringRangeQuery(range);
  if (telemetry) query.set('telemetry', telemetry);
  const path = `${scope}?${query}`;
  const read = useListData<WithData<MonitoringData>>(path, {
    active,
    scopes: [scope],
    merge: (current, change) => {
      const result = change.results?.[`${scope}/policy`] as WithData<MonitoringPolicy> | undefined;
      return result && result.data.revision >= current.data.policy.revision
        ? { data: { ...current.data, policy: result.data } }
        : undefined;
    },
  });
  const denied = read.error instanceof ApiClientError && [401, 403, 404].includes(read.error.status);
  useAgentRefresh(active && !denied, read.reload, 30_000);
  return { ...read, path, data: read.data?.data };
}
