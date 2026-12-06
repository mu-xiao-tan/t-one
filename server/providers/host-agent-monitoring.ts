import type { DatabaseConnection, RepositoryRecord } from '@nocobase/db';
import {
  defaultMonitoringPolicy, monitoringDay, monitoringFreshMs, monitoringMinute, monitoringTelemetryVersion,
  type MonitoringBatch, type MonitoringInput, type MonitoringLive, type MonitoringPolicy, type MonitoringTelemetry,
} from '../routes/host-agent-monitoring-schemas.js';
import { recordMonitoringAlerts } from './host-agent-monitor-alerts.js';
import { syncAgentInventoryVolumes } from './host-agent-inventory.js';
import { monitoringHistory, storeMonitoringSamples } from './host-agent-monitor-history.js';
import { monitoringTelemetryHistory } from './host-agent-telemetry-history.js';
import { agentError, digest, maxConfigRevision, type Binding } from './host-agent-state.js';

const policies = 'infraHostMonitorPolicies';
const liveRows = 'infraHostMonitorLive';
const batches = 'infraHostMonitorBatches';
const events = 'infraHostMonitorEvents';
type PolicyRow = RepositoryRecord & MonitoringPolicy & { serverId: string };
type LiveRow = RepositoryRecord & { bindingId: string; serverId: string; at: number; receivedAt: number; revision: number; observation: MonitoringLive };
type EventRow = { id: string; key: string; at: number | string; state: 'fault' | 'recovered' };

export async function monitoringPolicyFor(tx: DatabaseConnection, serverId: string): Promise<MonitoringPolicy> {
  const row = await tx.repository<PolicyRow>(policies).findOne({ filter: { serverId } });
  if (!row) return { ...defaultMonitoringPolicy, telemetryVersion: monitoringTelemetryVersion };
  const { revision, processNames, probeUrls, thresholds, notify } = row;
  return { revision, processNames, probeUrls, thresholds, notify, telemetryVersion: monitoringTelemetryVersion };
}

export async function setMonitoringPolicy(tx: DatabaseConnection, serverId: string, input: MonitoringInput) {
  const { expectedRevision, ...options } = input;
  const previous = await monitoringPolicyFor(tx, serverId);
  if (previous.revision !== expectedRevision) throw agentError('ABORTED', 'HOST_AGENT_MONITORING_CONFIG_CHANGED', 'The monitoring policy changed; reload before saving.');
  if (Object.entries(options).every(([key, value]) => JSON.stringify(value) === JSON.stringify(previous[key as keyof MonitoringPolicy]))) return previous;
  if (previous.revision === maxConfigRevision) throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_CONFIG_LIMIT', 'No further revisions can be created.');
  const policy = { ...options, revision: previous.revision + 1 };
  await tx.repository<PolicyRow>(policies).upsertOne({ filter: { serverId }, create: { serverId, ...policy }, update: policy });
  return { ...policy, telemetryVersion: monitoringTelemetryVersion };
}

function currentObservation(policy: MonitoringPolicy, live: MonitoringLive): MonitoringLive {
  const process = new Map(live.processes.tracked.map(({ name, state }) => [name, state]));
  const probes = new Set(policy.probeUrls);
  return {
    ...live,
    processes: {
      ...live.processes,
      tracked: policy.processNames.map((name) => {
        const observed = process.get(name) ?? 'unknown';
        return { name, state: !live.processes.complete && observed === 'stopped' ? 'unknown' : observed };
      }),
    },
    probes: live.probes.filter(({ url }) => probes.has(url)),
  };
}

// 调用者已核对现存凭据并锁定设备目标；历史写入、回执和事件同事务提交。
export async function storeMonitoring(tx: DatabaseConnection, binding: Pick<Binding, 'serverId' | 'id' | 'os'>, batch: MonitoringBatch, now: number) {
  const { serverId, id: bindingId } = binding;
  const checksum = digest(JSON.stringify(batch));
  const prior = await tx.query.selectFrom(batches).select('digest').where('bindingId', '=', bindingId).where('id', '=', batch.id).value<string>('digest');
  if (prior !== undefined) {
    if (prior !== checksum) throw agentError('ABORTED', 'HOST_AGENT_MONITORING_BATCH_MISMATCH', 'The monitoring batch ID was already used with different data.');
    return;
  }
  // Windows 没有 Linux 负载均值，不能把其 CPU 用量解释成负载。
  const normalize = <T extends { telemetry?: MonitoringTelemetry }>(row: T): T =>
    binding.os === 'windows' && row.telemetry?.load ? { ...row, telemetry: { ...row.telemetry, load: null } } : row;
  await storeMonitoringSamples(tx, serverId, bindingId, binding.os === 'windows' ? batch.samples.map(normalize) : batch.samples, now);
  const live = batch.live;
  if (live && live.at <= now + monitoringMinute && live.at > now - monitoringFreshMs) {
    const policy = await monitoringPolicyFor(tx, serverId);
    if (live.revision === policy.revision) {
      const repo = tx.repository<LiveRow>(liveRows);
      const previous = await repo.findOne({ filter: { bindingId }, select: (s) => s.fields('at') });
      if (!previous || live.at > Number(previous.at)) {
        const observation = currentObservation(policy, normalize(live));
        const values = { at: live.at, receivedAt: now, revision: live.revision, observation };
        await repo.upsertOne({ filter: { bindingId }, create: { bindingId, serverId, ...values }, update: values });
        if (observation.telemetry?.volumes.length) {
          await syncAgentInventoryVolumes(tx, serverId, observation.telemetry.volumes, now);
        }
        await recordMonitoringAlerts(tx, { serverId, bindingId, policy, live: observation, receivedAt: now, previousObservationAt: previous ? Number(previous.at) : undefined });
      }
    }
  }
  await tx.query.insertInto(batches).values({ bindingId, serverId, id: batch.id, digest: checksum, at: now }).execute();
}

export async function readMonitoring(tx: DatabaseConnection, serverId: string, binding: Pick<Binding, 'id' | 'status' | 'os'> | undefined, days: number, now: number, telemetry?: string) {
  const bindingId = binding?.id ?? null;
  const [policy, observation, historical, occurrences, telemetryHistory] = await Promise.all([
    monitoringPolicyFor(tx, serverId),
    binding?.status === 'active' && binding.os
      ? tx.repository<LiveRow>(liveRows).findOne({ filter: { bindingId: binding.id } }) : undefined,
    monitoringHistory(tx, serverId, bindingId, days, now),
    bindingId ? tx.query.selectFrom(events).select(['id', 'key', 'state', 'at']).where('serverId', '=', serverId)
      .where('bindingId', '=', bindingId).where('at', '>=', now - days * monitoringDay).orderBy('at', 'desc').orderBy('id', 'desc').limit(100).execute<EventRow>() : [],
    telemetry ? monitoringTelemetryHistory(tx, bindingId, days, now, telemetry) : undefined,
  ]);
  const live = observation ? {
    ...observation.observation, receivedAt: Number(observation.receivedAt),
    stale: observation.revision !== policy.revision || now - Number(observation.receivedAt) >= monitoringFreshMs ||
      now - Number(observation.at) >= monitoringFreshMs,
  } : null;
  return { policy, windowEnd: now, live, historical, events: occurrences.map((event) => ({ ...event, at: Number(event.at) })),
    ...(telemetryHistory && { telemetryHistory }), ...(binding?.os === 'linux' || binding?.os === 'windows' ? { os: binding.os } : {}) };
}
