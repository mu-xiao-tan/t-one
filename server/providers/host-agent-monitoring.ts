import type { DatabaseConnection, RepositoryRecord } from '@nocobase/db';
import { hostVolumeTotalKey } from '../../shared/host-volume-capacity.js';
import type { MonitoringRetention } from '../../shared/monitoring-retention.js';
import {
  defaultMonitoringPolicy, monitoringDay, monitoringFreshMs, monitoringMinute, monitoringTelemetryVersion,
  type MonitoringBatch, type MonitoringInput, type MonitoringLive, type MonitoringPolicy, type MonitoringTelemetry,
} from '../routes/host-agent-monitoring-schemas.js';
import { recordMonitoringAlerts } from './host-agent-monitor-alerts.js';
import { readAgentDefaults } from './host-agent-defaults.js';
import { syncAgentInventoryVolumes } from './host-agent-inventory.js';
import { monitoringHistory, storeMonitoringSamples } from './host-agent-monitor-history.js';
import { monitoringTelemetryHistory } from './host-agent-telemetry-history.js';
import { coreMonitoringKey, enableSecondsMonitoring, readSecondsSeries, secondsCatalog, storeSecondsMonitoring } from './host-agent-monitoring-tiers.js';
import { agentError, digest, maxConfigRevision, type Binding } from './host-agent-state.js';

const policies = 'infraHostMonitorPolicies';
const liveRows = 'infraHostMonitorLive';
const batches = 'infraHostMonitorBatches';
const events = 'infraHostMonitorEvents';
type PolicyRow = RepositoryRecord & MonitoringPolicy & { serverId: string };
type LiveRow = RepositoryRecord & { bindingId: string; serverId: string; at: number; receivedAt: number; revision: number; observation: MonitoringLive };
type EventRow = { id: string; key: string; at: number | string; state: 'fault' | 'recovered' };

export async function monitoringPolicyFor(tx: DatabaseConnection, serverId: string, seconds = false, bindingId?: string): Promise<MonitoringPolicy> {
  const row = await tx.repository<PolicyRow>(policies).findOne({ filter: { serverId } });
  const { revision, processNames, probeUrls, thresholds, notify, trackedResources } = row ?? defaultMonitoringPolicy;
  const policy: MonitoringPolicy = { revision, processNames, probeUrls, thresholds, notify, telemetryVersion: monitoringTelemetryVersion };
  if (!seconds) return policy;
  const { hostRetention } = await readAgentDefaults(tx);
  if (bindingId) await enableSecondsMonitoring(tx, bindingId);
  return { ...policy, sampleIntervalSeconds: hostRetention[0].bucketSeconds, trackedResources: trackedResources ?? [] };
}

export async function setMonitoringPolicy(tx: DatabaseConnection, serverId: string, input: MonitoringInput) {
  const { expectedRevision, ...options } = input;
  const current = await tx.repository<PolicyRow>(policies).findOne({ filter: { serverId } }) ?? defaultMonitoringPolicy;
  const revision = current.revision;
  const trackedResources = options.trackedResources ?? current.trackedResources ?? [];
  if (revision !== expectedRevision) throw agentError('ABORTED', 'HOST_AGENT_MONITORING_CONFIG_CHANGED', 'The monitoring policy changed; reload before saving.');
  const { processNames, probeUrls, thresholds, notify } = current;
  const previous: MonitoringPolicy = { revision, processNames, probeUrls, thresholds, notify, trackedResources: current.trackedResources ?? [] };
  if (Object.entries(options).every(([key, value]) => JSON.stringify(value) === JSON.stringify(previous[key as keyof MonitoringPolicy]))) {
    return { ...previous, telemetryVersion: monitoringTelemetryVersion };
  }
  if (revision === maxConfigRevision) throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_CONFIG_LIMIT', 'No further revisions can be created.');
  const policy = { ...options, revision: revision + 1, trackedResources };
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
  if ('format' in batch) {
    const [{ hostRetention }, policy] = await Promise.all([readAgentDefaults(tx),
      tx.repository<PolicyRow>(policies).findOne({ filter: { serverId }, select: (s) => s.fields('trackedResources') })]);
    await storeSecondsMonitoring(tx, bindingId, binding.os === 'windows' ? batch.samples.map(normalize) : batch.samples,
      policy?.trackedResources ?? [], hostRetention, now);
  } else await storeMonitoringSamples(tx, serverId, bindingId, binding.os === 'windows' ? batch.samples.map(normalize) : batch.samples, now);
  const live = 'live' in batch ? batch.live : undefined;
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

async function combinedMonitoringHistory(tx: DatabaseConnection, serverId: string, bindingId: string, days: number, now: number, width: number) {
  const [modern, legacy] = await Promise.all([readSecondsSeries(tx, bindingId, coreMonitoringKey, now - days * monitoringDay, now, width),
    monitoringHistory(tx, serverId, bindingId, days, now)]);
  return [...legacy.filter((point) => modern.first === undefined || point.at + point.spanSeconds * 1_000 <= modern.first),
    ...modern.points.map(({ at, spanSeconds, metrics }) => ({ at, spanSeconds, cpu: metrics[0], memory: metrics[1], disk: metrics[2] }))];
}

async function combinedTelemetryHistory(tx: DatabaseConnection, bindingId: string, days: number, now: number, key: string, width: number) {
  const legacy = await monitoringTelemetryHistory(tx, bindingId, days, now, key);
  const start = now - days * monitoringDay;
  if (key === 'catalog') {
    const recent = await secondsCatalog(tx, bindingId, start, now);
    if (!recent.length) return legacy;
    const choices = new Map(legacy.choices.map(({ key, name }) => [key, { key, name, at: 0 }]));
    for (const { key, label, at } of recent) {
      if ((choices.get(key)?.at ?? 0) <= Number(at)) choices.set(key, { key, name: label, at: Number(at) });
    }
    const entries = [...choices.values()].sort((a, b) => b.at - a.at || a.key.localeCompare(b.key));
    const processes = entries.filter(({ key }) => key.startsWith('process:')).slice(0, 16);
    const total = choices.get(hostVolumeTotalKey);
    const count = choices.get('processCount');
    return { choices: [...entries.filter(({ key }) => !key.startsWith('process:') && key !== 'processCount' && key !== hostVolumeTotalKey).slice(0, 25),
      ...(total ? [total] : []), ...(count ? [count] : []), ...processes].map(({ key, name }) => ({ key, name })), points: [] };
  }
  const modern = await readSecondsSeries(tx, bindingId, key, start, now, width);
  if (!modern.points.length) return legacy;
  return { choices: modern.label ? [{ key, name: modern.label }] : [],
    points: [...legacy.points.filter((point) => modern.first === undefined || point.at + point.spanSeconds * 1_000 <= modern.first), ...modern.points] };
}

function chartWidth(tiers: MonitoringRetention, days: number) {
  if (days === 1) return tiers[0].bucketSeconds;
  // A shortened head still permits a 24h mixed-resolution chart; longer periods pick the tier covering their range.
  const duration = days * monitoringDay / 1_000;
  return (tiers.find((tier) => tier.maxAgeSeconds >= duration) ?? tiers[tiers.length - 1]).bucketSeconds;
}

export async function readMonitoring(tx: DatabaseConnection, serverId: string, binding: Pick<Binding, 'id' | 'status' | 'os'> | undefined, days: number, now: number, telemetry?: string) {
  const bindingId = binding?.id ?? null;
  const width = bindingId ? chartWidth((await readAgentDefaults(tx)).hostRetention, days) : 60;
  const [policy, observation, historical, occurrences, telemetryHistory] = await Promise.all([
    tx.repository<PolicyRow>(policies).findOne({ filter: { serverId } }).then((row) => {
      const { revision, processNames, probeUrls, thresholds, notify, trackedResources } = row ?? defaultMonitoringPolicy;
      return { revision, processNames, probeUrls, thresholds, notify, telemetryVersion: monitoringTelemetryVersion,
        ...(trackedResources?.length ? { trackedResources } : {}) };
    }),
    binding?.status === 'active' && binding.os
      ? tx.repository<LiveRow>(liveRows).findOne({ filter: { bindingId: binding.id } }) : undefined,
    bindingId ? combinedMonitoringHistory(tx, serverId, bindingId, days, now, width) : [],
    bindingId ? tx.query.selectFrom(events).select(['id', 'key', 'state', 'at']).where('serverId', '=', serverId)
      .where('bindingId', '=', bindingId).where('at', '>=', now - days * monitoringDay).orderBy('at', 'desc').orderBy('id', 'desc').limit(100).execute<EventRow>() : [],
    telemetry ? (bindingId ? combinedTelemetryHistory(tx, bindingId, days, now, telemetry, width) : { choices: [], points: [] }) : undefined,
  ]);
  const live = observation ? {
    ...observation.observation, receivedAt: Number(observation.receivedAt),
    stale: observation.revision !== policy.revision || now - Number(observation.receivedAt) >= monitoringFreshMs ||
      now - Number(observation.at) >= monitoringFreshMs,
  } : null;
  return { policy, windowEnd: now, live, historical, events: occurrences.map((event) => ({ ...event, at: Number(event.at) })),
    ...(telemetryHistory && { telemetryHistory }), ...(binding?.os === 'linux' || binding?.os === 'windows' ? { os: binding.os } : {}) };
}
