import { isUniqueConstraintViolation, type DatabaseConnection, type DatabaseManager, type RepositoryRecord } from '@nocobase/db';
import type { MonitoringRetention } from '../../shared/monitoring-retention.js';
import type { MonitoringSecondsSample } from '../routes/host-agent-monitoring-schemas.js';
import { readAgentDefaults } from './host-agent-defaults.js';
import { agentError, digest } from './host-agent-state.js';
import { addTelemetry, emptyMetrics, presentMetrics, telemetryReadings, type Metrics, type Values } from './host-agent-telemetry-history.js';

const rollups = 'infraHostMonitorTiers';
const states = 'infraHostMonitorSecondsState';
const batchSize = 180;
export const coreMonitoringKey = 'resources';

type Dimension = RepositoryRecord & { bindingId: string; at: number; spanSeconds: number; key: string; label: string; raw: boolean; archived: boolean };
type Rollup = Dimension & { metrics: Metrics; labelAt: number };
const floor = (at: number, spanSeconds: number) => Math.floor(at / (spanSeconds * 1_000)) * spanSeconds * 1_000;

export async function enableSecondsMonitoring(tx: DatabaseConnection, bindingId: string) {
  if (await tx.query.selectFrom(states).where('bindingId', '=', bindingId).exists()) return;
  await tx.transaction(async (savepoint) => {
    await savepoint.query.insertInto(states).values({ bindingId, sealedBefore: 0 }).execute();
  }).catch((error: unknown) => {
    if (!isUniqueConstraintViolation(error)) throw error;
  });
}

// The same write lock serializes reports, duplicate detection, and raw compaction per binding.
async function lockSeconds(tx: DatabaseConnection, bindingId: string) {
  await tx.query.updateTable(states).set({ bindingId }).where('bindingId', '=', bindingId).execute();
  const sealed = await tx.query.selectFrom(states).select('sealedBefore')
    .where('bindingId', '=', bindingId).value<number | string>('sealedBefore');
  return sealed === undefined ? undefined : Number(sealed);
}

export async function storeSecondsMonitoring(tx: DatabaseConnection, bindingId: string, samples: readonly MonitoringSecondsSample[], names: readonly string[], retention: MonitoringRetention, now: number) {
  const sealed = await lockSeconds(tx, bindingId);
  if (sealed === undefined) throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_MONITORING_SECONDS_UNAVAILABLE', 'Second-level monitoring was not negotiated.');
  const head = retention[0];
  const oldest = Math.max(sealed, now - head.maxAgeSeconds * 1_000);
  const eligible = samples.filter((sample) => sample.at >= oldest && sample.at <= now + 60_000 && sample.spanSeconds === head.bucketSeconds);
  if (!eligible.length) return;
  const existing = new Set((await tx.query.selectFrom(rollups).select('at').where('bindingId', '=', bindingId).where('raw', '=', true)
    .where('key', '=', coreMonitoringKey).where('at', 'in', eligible.map(({ at }) => at)).pluck<number | string>('at')).map(Number));
  const keys = new Map(names.map((name) => [name, `process:${digest(name).slice(0, 16)}`]));
  const rows: Rollup[] = [];
  for (const sample of eligible) {
    if (existing.has(sample.at)) continue;
    const { at, spanSeconds, cpuPercent, memoryPercent, rootDiskPercent, processCount, telemetry, processResources } = sample;
    const put = (key: string, label: string, values: Values) => {
      const metrics = emptyMetrics();
      addTelemetry(metrics, values);
      rows.push({ bindingId, at, spanSeconds, key, label, labelAt: at, metrics, raw: true, archived: false });
    };
    // One core row identifies the sample even when all resource counters were unavailable.
    put(coreMonitoringKey, coreMonitoringKey, [cpuPercent, memoryPercent, rootDiskPercent]);
    if (processCount != null) put('processCount', 'processCount', [processCount]);
    if (telemetry) for (const { key, label, values } of telemetryReadings(telemetry)) {
      if (values.some((value) => value !== null)) put(key, label, values);
    }
    for (const { name, cpuPercent, rssBytes } of processResources ?? []) {
      const key = keys.get(name);
      if (key && (cpuPercent !== null || rssBytes !== null)) put(key, name, [cpuPercent, rssBytes]);
    }
  }
  const repo = tx.repository<Rollup>(rollups);
  for (let i = 0; i < rows.length; i += 100) {
    const [first, ...rest] = rows.slice(i, i + 100);
    if (first) await repo.createMany({ values: [first, ...rest] });
  }
}

function merge(metrics: Metrics, incoming: Metrics) {
  for (const [i, value] of incoming.entries()) {
    if (!value) continue;
    const prior = metrics[i];
    if (prior) {
      prior.sum += value.sum;
      prior.count += value.count;
      prior.min = Math.min(prior.min, value.min);
      prior.max = Math.max(prior.max, value.max);
    } else metrics[i] = { ...value };
  }
}

export async function readSecondsSeries(tx: DatabaseConnection, bindingId: string, key: string, start: number, now: number, displayWidth: number) {
  const rows = await tx.repository<Rollup>(rollups).findMany({ filter: (f) => f.and([
    f.string('bindingId').eq(bindingId), f.boolean('archived').isFalse(), f.string('key').eq(key), f.number('at').lte(now),
    f.or([f.number('at').gte(start), f.and([f.boolean('raw').isFalse(), f.number('at').gte(start - 86_400_000)])]),
  ]) });
  const eligible = rows.filter(({ at, spanSeconds, raw }) => raw ? Number(at) >= start : Number(at) + spanSeconds * 1_000 > start);
  let first: number | undefined;
  const byTime = eligible.map(({ at, spanSeconds, raw, label, labelAt, metrics }) => {
    at = Number(at);
    first = first === undefined ? at : Math.min(first, at);
    if (displayWidth > spanSeconds && (raw || displayWidth % spanSeconds === 0)) {
      at = floor(at, displayWidth);
      spanSeconds = displayWidth;
    }
    return { at, spanSeconds, label, labelAt, metrics };
  }).sort((a, b) => a.at - b.at || b.spanSeconds - a.spanSeconds);
  const points: { at: number; spanSeconds: number; metrics: Metrics }[] = [];
  let label: { name: string; at: number } | undefined;
  for (const row of byTime) {
    const { at } = row;
    const labelAt = Number(row.labelAt);
    if (!label || labelAt > label.at) label = { at: labelAt, name: row.label };
    const last = points.at(-1);
    // During a bounded migration, a bucket may coexist with its still-unprocessed children.
    const point = last && at + 1_000 * row.spanSeconds <= last.at + 1_000 * last.spanSeconds
      ? last : { at, spanSeconds: row.spanSeconds, metrics: emptyMetrics() };
    if (point !== last) points.push(point);
    merge(point.metrics, row.metrics);
  }
  return { first: points[0]?.at ?? first, label: label?.name, points: points.filter(({ metrics }) => metrics.some(Boolean))
    .map(({ at, spanSeconds, metrics }) => ({ at, spanSeconds, metrics: presentMetrics(metrics) })) };
}

export async function secondsCatalog(tx: DatabaseConnection, bindingId: string, start: number, now: number) {
  const base = tx.query.selectFrom(rollups)
    .where('bindingId', '=', bindingId).where('archived', '=', false).where('key', '!=', coreMonitoringKey);
  // 聚合桶对齐到自己的粒度。同一粒度只有一个桶可能跨越左边界。
  const widths = await base.where('raw', '=', false).where('at', '>=', start - 86_400_000).where('at', '<', start)
    .select('spanSeconds').distinct().pluck<number>('spanSeconds');
  const keys = await base.select(({ fn }) => ['key', fn.max('at').as('latest')]).where('at', '<=', now)
    .where((eb) => eb.or([eb('at', '>=', start), ...widths.map((width) => eb.and([
      eb('raw', '=', false), eb('spanSeconds', '=', width), eb('at', '=', floor(start, width)),
    ]))]))
    .groupBy('key').orderBy('latest', 'desc').orderBy('key').limit(43)
    .execute<{ key: string; latest: number | string }>();
  if (!keys.length) return [];
  return tx.query.selectFrom(rollups).select(['at', 'key', 'label']).where('bindingId', '=', bindingId).where('archived', '=', false)
    .where((eb) => eb.or(keys.map(({ key, latest }) => eb.and([eb('key', '=', key), eb('at', '=', latest)]))))
    .execute<{ at: number | string; key: string; label: string }>();
}

async function purgeArchived(db: DatabaseManager) {
  const tx = db.connection();
  const rows = await tx.query.selectFrom(rollups).select(['bindingId', 'at', 'spanSeconds', 'key', 'raw']).where('archived', '=', true)
    .orderBy('at').limit(batchSize).execute<Dimension>();
  if (rows.length) await tx.query.deleteFrom(rollups).where('archived', '=', true)
    .where((eb) => eb.or(rows.map(({ bindingId, at, spanSeconds, key, raw }) => eb.and([
      eb('bindingId', '=', bindingId), eb('at', '=', at), eb('spanSeconds', '=', spanSeconds), eb('key', '=', key), eb('raw', '=', raw),
    ])))).execute();
}

async function compact(db: DatabaseManager, raw: boolean, sourceWidth: number, cutoff: number, destination: number) {
  const first = await db.connection().query.selectFrom(rollups).select('bindingId').where('archived', '=', false).where('raw', '=', raw)
    .where('spanSeconds', '=', sourceWidth).where('at', '<', cutoff)
    .orderBy('at').orderBy('bindingId').limit(1).executeTakeFirst<{ bindingId: string }>();
  if (!first) return false;
  const { bindingId } = first;
  return db.transaction(async (tx) => {
    if (await lockSeconds(tx, bindingId) === undefined) return false;
    const rows = await tx.repository<Rollup>(rollups).findMany({ filter: (f) => f.and([
      f.string('bindingId').eq(bindingId), f.boolean('archived').isFalse(), raw ? f.boolean('raw').isTrue() : f.boolean('raw').isFalse(),
      f.number('at').lt(cutoff), f.number('spanSeconds').eq(sourceWidth),
    ]), limit: batchSize, sort: (s) => [s.field('at').asc(), s.field('key').asc()] });
    if (!rows.length) return false;
    const repo = tx.repository<Rollup>(rollups);
    if (destination) {
      const groups = new Map<string, Rollup>();
      for (const row of rows) {
        const at = floor(Number(row.at), destination);
        const key = `${at}:${row.key}`;
        let target = groups.get(key);
        if (!target) {
          const existing = await repo.findOne({ filter: { bindingId, at, key: row.key, spanSeconds: destination, raw: false } });
          target = existing && !existing.archived ? existing : { bindingId, at, key: row.key, spanSeconds: destination,
            label: row.label, labelAt: Number(row.labelAt), metrics: emptyMetrics(), raw: false, archived: false };
          groups.set(key, target);
        }
        const labelAt = Number(row.labelAt);
        if (labelAt >= Number(target.labelAt)) {
          target.labelAt = labelAt;
          target.label = row.label;
        }
        merge(target.metrics, row.metrics);
      }
      for (const { at, key, spanSeconds, label, labelAt, metrics } of groups.values()) {
        await repo.upsertOne({ filter: { bindingId, at, key, spanSeconds, raw: false }, create: { bindingId, at, key, spanSeconds, label, labelAt, metrics, raw: false, archived: false },
          update: { label, labelAt, metrics, archived: false } });
      }
    }
    await tx.query.updateTable(rollups).set({ archived: true }).where('bindingId', '=', bindingId).where('raw', '=', raw)
      .where('spanSeconds', '=', sourceWidth).where('archived', '=', false)
      .where((eb) => eb.or(rows.map(({ at, key }) => eb.and([eb('at', '=', at), eb('key', '=', key)])))).execute();
    if (raw) await tx.query.updateTable(states).set({ sealedBefore: cutoff })
      .where('bindingId', '=', bindingId).where('sealedBefore', '<', cutoff).execute();
    return true;
  });
}

export async function compactSecondsMonitoring(db: DatabaseManager, now: number) {
  const { hostRetention } = await readAgentDefaults(db.connection());
  const last = hostRetention.at(-1);
  if (!last) return;
  // Finishing cleanup is safe after a crash between commit and physical deletion.
  await purgeArchived(db);
  for (const raw of [true, false]) {
    const widths = (await db.connection().query.selectFrom(rollups).select('spanSeconds')
      .where('archived', '=', false).where('raw', '=', raw).distinct().orderBy('spanSeconds').pluck<number | string>('spanSeconds')).map(Number);
    let budget = 32;
    for (const width of widths) {
      const targets = [{ cutoff: floor(now - last.maxAgeSeconds * 1_000, width), width: 0 }];
      for (let i = hostRetention.length - 1; i > 0; i--) {
        const tier = hostRetention[i];
        if (tier.bucketSeconds > width || raw && tier.bucketSeconds === width) {
          // A raw reading represents its timestamp; an existing rollup covers its full interval and cannot be split.
          if (!raw && tier.bucketSeconds % width !== 0) continue;
          targets.push({ cutoff: floor(now - hostRetention[i - 1].maxAgeSeconds * 1_000, tier.bucketSeconds), width: tier.bucketSeconds });
        }
      }
      for (const target of targets) {
        while (budget > 0 && await compact(db, raw, width, target.cutoff, target.width)) {
          budget--;
          await purgeArchived(db);
        }
        if (!budget) break;
      }
      if (!budget) break;
    }
  }
}
