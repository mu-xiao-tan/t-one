import type { DatabaseConnection, DatabaseManager, RepositoryFilter, RepositoryRecord } from '@nocobase/db';
import { hostVolumeTotalKey, sumHostVolumes } from '../../shared/host-volume-capacity.js';
import { monitoringDay, monitoringMinute, monitoringTelemetryChoiceLimit, type MonitoringSample, type MonitoringTelemetry } from '../routes/host-agent-monitoring-schemas.js';

const samples = 'infraHostTelemetrySamples';
const rollups = 'infraHostTelemetryRollups';
const tenMinutes = 10 * monitoringMinute;
const catalogLimit = monitoringTelemetryChoiceLimit - 1;

export type Values = (number | null)[];
type Aggregate = { sum: number; min: number; max: number; count: number };
export type Metrics = (Aggregate | null)[];
type DimensionRow = RepositoryRecord & { serverId: string; bindingId: string; key: string; label: string; at: number };
type SampleRow = DimensionRow & { values: Values };
type RollupRow = DimensionRow & { metrics: Metrics; labelAt: number };

export function* telemetryReadings(telemetry: MonitoringTelemetry) {
  if (telemetry.load) {
    const { one, five, fifteen } = telemetry.load;
    yield { key: 'load', label: 'load', values: [one, five, fifteen] satisfies Values };
  }
  const volumeTotal = sumHostVolumes(telemetry.volumes);
  // 同一采样时刻的卷采样合计，不能用各卷汇总桶的极值或百分比倒推。
  if (volumeTotal) {
    const { usedBytes, totalBytes } = volumeTotal;
    yield { key: hostVolumeTotalKey, label: hostVolumeTotalKey, values: [100 * usedBytes / totalBytes, usedBytes, totalBytes] satisfies Values };
  }
  for (const row of telemetry.volumes) {
    yield { key: `volume:${row.id}`, label: row.name, values: [100 * row.usedBytes / row.totalBytes, row.usedBytes, row.totalBytes] satisfies Values };
  }
  for (const row of telemetry.interfaces) {
    yield { key: `network:${row.id}`, label: row.name, values: [row.rxBytesPerSecond, row.txBytesPerSecond, row.rxBytes, row.txBytes, row.rxLinkBitsPerSecond, row.txLinkBitsPerSecond] satisfies Values };
  }
  for (const row of telemetry.diskIo) {
    yield { key: `disk:${row.id}`, label: row.name, values: [row.readBytesPerSecond, row.writeBytesPerSecond, null] satisfies Values };
  }
}

export const emptyMetrics = (): Metrics => [null, null, null, null, null, null];

export function presentMetrics(metrics: Metrics) {
  return metrics.map((value) => value && { avg: value.sum / value.count, min: value.min, max: value.max, count: value.count });
}

export async function storeMonitoringTelemetry(tx: DatabaseConnection, serverId: string, bindingId: string, input: readonly MonitoringSample[]) {
  const eligible = input.filter(({ telemetry }) => telemetry !== undefined);
  if (!eligible.length) return;
  const existing = new Set((await tx.query.selectFrom(samples).select('at').where('bindingId', '=', bindingId)
    .where('at', 'in', eligible.map(({ at }) => at)).distinct().pluck<number | string>('at')).map(Number));
  const repo = tx.repository<SampleRow>(samples);
  const rows: SampleRow[] = [];
  for (const { at, telemetry } of eligible) {
    if (!telemetry || existing.has(at)) continue;
    for (const reading of telemetryReadings(telemetry)) rows.push({ ...reading, at, bindingId, serverId });
  }
  // 兼容 SQLite 的参数上限；Repository 统一处理各方言的 JSON 编码。
  for (let i = 0; i < rows.length; i += 100) {
    const [first, ...rest] = rows.slice(i, i + 100);
    if (first) await repo.createMany({ values: [first, ...rest] });
  }
}

export function addTelemetry(metrics: Metrics, values: Values) {
  values.forEach((value, index) => {
    if (value === null) return;
    const prior = metrics[index];
    if (prior) {
      prior.sum += value;
      prior.count += 1;
      prior.min = Math.min(prior.min, value);
      prior.max = Math.max(prior.max, value);
    } else metrics[index] = { sum: value, min: value, max: value, count: 1 };
  });
}

async function catalog(db: DatabaseConnection, table: string, bindingId: string, start: number, now: number) {
  const rows = await db.query.selectFrom(table).select(({ fn }) => ['key', fn.max('at').as('latest')])
    .where('bindingId', '=', bindingId).where('at', '>=', start).where('at', '<=', now)
    .where('key', '!=', hostVolumeTotalKey)
    .groupBy('key').orderBy('latest', 'desc').orderBy('key', 'asc').limit(catalogLimit).execute<{ key: string; latest: number | string }>();
  if (!rows.length) return [];
  const labels = await db.query.selectFrom(table).select(['key', 'label', 'at']).where('bindingId', '=', bindingId)
    .where((eb) => eb.or(rows.map(({ key, latest }) => eb.and([eb('key', '=', key), eb('at', '=', latest)]))))
    .execute<{ key: string; label: string; at: number | string }>();
  return labels.map(({ key, label, at }) => ({ key, name: label, at: Number(at) }));
}

export async function monitoringTelemetryHistory(db: DatabaseConnection, bindingId: string, start: number, now: number, selection: string) {
  const width = now - start <= monitoringDay ? monitoringMinute : tenMinutes;
  const rollupStart = Math.floor(start / tenMinutes) * tenMinutes;
  if (selection === 'catalog') {
    const [recent, archived, volumeTotals] = await Promise.all([
      catalog(db, samples, bindingId, start, now), catalog(db, rollups, bindingId, rollupStart, now),
      Promise.all(([[samples, start], [rollups, rollupStart]] as const).map(([table, beginning]) => db.query.selectFrom(table)
        .where('bindingId', '=', bindingId).where('key', '=', hostVolumeTotalKey).where('at', '>=', beginning).where('at', '<=', now).exists())),
    ]);
    const unique = new Map([...archived, ...recent].map(({ key, name, at }) => [key, { key, name, at }]));
    const choices = [...unique.values()].sort((a, b) => b.at - a.at || a.key.localeCompare(b.key)).slice(0, catalogLimit)
      .map(({ key, name }) => ({ key, name }));
    if (volumeTotals.some(Boolean)) {
      const firstVolume = choices.findIndex(({ key }) => key.startsWith('volume:'));
      choices.splice(firstVolume < 0 ? choices.length : firstVolume, 0, { key: hostVolumeTotalKey, name: hostVolumeTotalKey });
    }
    return { choices, points: [] };
  }
  const filter = (beginning: number): RepositoryFilter<DimensionRow> => (f) => f.and([
    f.string('bindingId').eq(bindingId), f.string('key').eq(selection), f.number('at').gte(beginning), f.number('at').lte(now),
  ]);
  const [recent, archived] = await Promise.all([
    db.repository<SampleRow>(samples).findMany({ filter: filter(start), select: (s) => s.fields('at', 'values') }),
    db.repository<RollupRow>(rollups).findMany({ filter: filter(rollupStart), select: (s) => s.fields('at', 'metrics') }),
  ]);
  const groups = new Map<number, { metrics: Metrics; span: number }>();
  for (const { at, metrics } of archived) groups.set(Number(at), { metrics, span: tenMinutes });
  for (const row of recent) {
    const time = Number(row.at);
    const rollup = groups.get(Math.floor(time / tenMinutes) * tenMinutes);
    const at = Math.floor(time / width) * width;
    const group = (rollup?.span === tenMinutes ? rollup : groups.get(at)) ?? { metrics: emptyMetrics(), span: width };
    addTelemetry(group.metrics, row.values);
    if (group !== rollup) groups.set(at, group);
  }
  const points = [...groups].sort(([a], [b]) => a - b).map(([at, { metrics, span }]) => ({
    at, spanSeconds: span / 1000,
    metrics: presentMetrics(metrics),
  }));
  return { choices: [], points };
}

export async function compactMonitoringTelemetry(db: DatabaseManager, oldest: number, cutoff: number) {
  const conn = db.connection();
  await conn.query.deleteFrom(samples).where('at', '<', oldest).execute();
  await conn.query.deleteFrom(rollups).where('at', '<', oldest).execute();
  for (let i = 0; i < 32; i += 1) {
    const consumed = await db.transaction(async (tx) => {
      const first = await tx.query.selectFrom(samples).select(['bindingId', 'serverId', 'at']).where('at', '<', cutoff)
        .orderBy('at', 'asc').orderBy('bindingId', 'asc').limit(1).executeTakeFirst<DimensionRow>();
      if (!first) return false;
      const { bindingId, serverId } = first;
      // 每批最多一小时，每个十分钟桶只处理一次，并与原始记录删除同事务提交。
      const boundary = Math.min(cutoff, Math.floor(Number(first.at) / tenMinutes) * tenMinutes + 6 * tenMinutes);
      const rows = await tx.repository<SampleRow>(samples).findMany({ filter: (f) => f.and([f.string('bindingId').eq(bindingId), f.number('at').lt(boundary)]) });
      const groups = new Map<string, RollupRow>();
      for (const row of rows) {
        const at = Math.floor(Number(row.at) / tenMinutes) * tenMinutes;
        const labelAt = Number(row.at);
        const key = `${at}:${row.key}`;
        const group = groups.get(key) ?? { at, bindingId, serverId, key: row.key, label: row.label, labelAt, metrics: emptyMetrics() };
        if (labelAt > group.labelAt) {
          group.label = row.label;
          group.labelAt = labelAt;
        }
        addTelemetry(group.metrics, row.values);
        groups.set(key, group);
      }
      const repo = tx.repository<RollupRow>(rollups);
      const grouped = [...groups.values()];
      for (let j = 0; j < grouped.length; j += 100) {
        const [first, ...rest] = grouped.slice(j, j + 100);
        if (first) await repo.createMany({ values: [first, ...rest] });
      }
      await tx.query.deleteFrom(samples).where('bindingId', '=', bindingId).where('at', '<', boundary).execute();
      return true;
    });
    if (!consumed) break;
  }
}
