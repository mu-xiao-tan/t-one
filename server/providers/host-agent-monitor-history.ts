import type { DatabaseConnection, DatabaseManager, RepositoryRecord } from '@nocobase/db';
import { monitoringDay, monitoringMinute, type MonitoringSample } from '../routes/host-agent-monitoring-schemas.js';
import { compactMonitoringTelemetry, storeMonitoringTelemetry } from './host-agent-telemetry-history.js';
import { compactSecondsMonitoring } from './host-agent-monitoring-tiers.js';

const samples = 'infraHostMonitorSamples';
const rollups = 'infraHostMonitorRollups';
const tenMinutes = 10 * monitoringMinute;
export const monitoringRawCutoff = (now: number) => Math.floor((now - 7 * monitoringDay) / tenMinutes) * tenMinutes;

type Aggregate = { sum: number; min: number; max: number; count: number };
type Metrics = [Aggregate | null, Aggregate | null, Aggregate | null];
type SampleRow = RepositoryRecord & MonitoringSample & { bindingId: string; serverId: string };
type RollupRow = RepositoryRecord & { serverId: string; bindingId: string; at: number; metrics: Metrics };

function combine(a: Aggregate | null, b: Aggregate | null) {
  if (!b) return a;
  if (!a) return { ...b };
  a.sum += b.sum;
  a.min = Math.min(a.min, b.min);
  a.max = Math.max(a.max, b.max);
  a.count += b.count;
  return a;
}

function merge(metrics: Metrics, values: Metrics) {
  metrics[0] = combine(metrics[0], values[0]);
  metrics[1] = combine(metrics[1], values[1]);
  metrics[2] = combine(metrics[2], values[2]);
}

function single(value: number | null) {
  return value === null ? null : { sum: value, min: value, max: value, count: 1 };
}
function fromSample(sample: MonitoringSample): Metrics {
  return [single(sample.cpuPercent), single(sample.memoryPercent), single(sample.rootDiskPercent)];
}
function present(metric: Aggregate | null) {
  return metric && { avg: metric.sum / metric.count, min: metric.min, max: metric.max, count: metric.count };
}

export async function storeMonitoringSamples(tx: DatabaseConnection, serverId: string, bindingId: string, input: readonly MonitoringSample[], now: number) {
  const earliest = monitoringRawCutoff(now);
  const latest = Math.floor((now + monitoringMinute) / monitoringMinute) * monitoringMinute;
  const valid = input.filter(({ at }) => at >= earliest && at <= latest);
  if (!valid.length) return;
  const existing = new Set((await tx.query.selectFrom(samples).select('at').where('bindingId', '=', bindingId)
    .where('at', 'in', valid.map(({ at }) => at)).pluck<number | string>('at')).map(Number));
  const rows = valid.filter(({ at }) => !existing.has(at)).map(({ telemetry: _telemetry, ...sample }) => ({ ...sample, bindingId, serverId }));
  if (rows.length) await tx.query.insertInto(samples).values(rows).execute();
  await storeMonitoringTelemetry(tx, serverId, bindingId, valid);
}

export async function monitoringHistory(db: DatabaseConnection, serverId: string, bindingId: string, start: number, now: number) {
  const width = now - start <= monitoringDay ? monitoringMinute : tenMinutes;
  const rollupStart = Math.floor(start / tenMinutes) * tenMinutes;
  const [rows, older] = await Promise.all([
    db.query.selectFrom(samples).select(['at', 'cpuPercent', 'memoryPercent', 'rootDiskPercent'])
      .where('serverId', '=', serverId).where('bindingId', '=', bindingId).where('at', '>=', start).where('at', '<=', now).execute<MonitoringSample>(),
    db.repository<RollupRow>(rollups).findMany({ filter: (f) => f.and([
      f.string('serverId').eq(serverId), f.string('bindingId').eq(bindingId), f.number('at').gte(rollupStart), f.number('at').lte(now),
    ]) }),
  ]);
  const groups = new Map<number, { metrics: Metrics; span: number }>();
  for (const { at, metrics } of older) groups.set(Number(at), { metrics, span: tenMinutes });
  for (const row of rows) {
    const time = Number(row.at);
    const rollup = groups.get(Math.floor(time / tenMinutes) * tenMinutes);
    const at = Math.floor(time / width) * width;
    const group = (rollup?.span === tenMinutes ? rollup : groups.get(at)) ?? { metrics: [null, null, null] as Metrics, span: width };
    merge(group.metrics, fromSample(row));
    if (group !== rollup) groups.set(at, group);
  }
  return [...groups].sort(([a], [b]) => a - b).map(([at, { metrics: [cpu, memory, disk], span }]) => ({ at, spanSeconds: span / 1000, cpu: present(cpu), memory: present(memory), disk: present(disk) }));
}

export async function compactMonitoring(db: DatabaseManager, now: number) {
  await compactSecondsMonitoring(db, now);
  const conn = db.connection();
  const oldest = Math.floor((now - 30 * monitoringDay) / tenMinutes) * tenMinutes;
  await conn.query.deleteFrom(samples).where('at', '<', oldest).execute();
  await conn.query.deleteFrom(rollups).where('at', '<', oldest).execute();
  await conn.query.deleteFrom('infraHostMonitorBatches').where('at', '<', now - 8 * monitoringDay).execute();
  await conn.query.deleteFrom('infraHostMonitorEvents').where('at', '<', now - 30 * monitoringDay).execute();
  // 每次只迁移完整的单设备窗口，事务中同时写汇总和删原始数据。
  const cutoff = monitoringRawCutoff(now);
  await compactMonitoringTelemetry(db, oldest, cutoff);
  for (let i = 0; i < 32; i++) {
    const consumed = await db.transaction(async (tx) => {
      const first = await tx.query.selectFrom(samples).select(['bindingId', 'at']).where('at', '<', cutoff)
        .orderBy('at').limit(1).executeTakeFirst<{ bindingId: string; at: number | string }>();
      if (!first) return false;
      const rows = await tx.query.selectFrom(samples).selectAll().where('bindingId', '=', first.bindingId)
        .where('at', '<', cutoff).orderBy('at').limit(600).execute<SampleRow>();
      if (!rows.length) return false;
      const boundary = rows.length === 600 ? Math.floor(Number(rows[rows.length - 1].at) / tenMinutes) * tenMinutes : cutoff;
      const grouped = new Map<number, Metrics>();
      for (const row of rows) {
        const at = Math.floor(Number(row.at) / tenMinutes) * tenMinutes;
        if (at >= boundary) break;
        const metrics = grouped.get(at) ?? [null, null, null];
        merge(metrics, fromSample(row));
        grouped.set(at, metrics);
      }
      for (const [at, metrics] of grouped) {
        await tx.repository<RollupRow>(rollups).createOne({ values: { at, metrics, bindingId: first.bindingId, serverId: rows[0].serverId } });
      }
      await tx.query.deleteFrom(samples).where('bindingId', '=', first.bindingId).where('at', '<', boundary).execute();
      return true;
    });
    if (!consumed) break;
  }
}
