import type { DatabaseConnection, DatabaseManager } from '@nocobase/db';
import { z } from 'zod';
import { dockerProjectKey } from '../../shared/agent-docker-project.js';
import { defaultRetention } from '../../shared/monitoring-retention.js';
import { monitoringWindowQuery, type MonitoringWindow } from '../../shared/monitoring-window.js';
import type { DockerSnapshot } from '../routes/agent-docker-schemas.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import { targetCollection } from './host-agent-state.js';

const history = 'infraAgentDockerHistory';
const metrics = ['running', 'stopped', 'unhealthy'] as const;
const trendColumns = ['history.at', 'history.spanSeconds', ...metrics.flatMap((metric) =>
  ['Sum', 'Count', 'Min', 'Max'].map((part) => `history.${metric}${part}`))];
const chartWidths = [30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 14_400, 21_600, 43_200, 86_400];
const chartSlots = 480;
const projectCatalogLimit = 128;
const batchSize = 256;
// 一个 INSERT 最多绑定 864 个值，兼容 SQLite 的低参数上限。
const insertBatchSize = 48;
const batchesPerRun = 12;
const retainedSeconds = defaultRetention[defaultRetention.length - 1].maxAgeSeconds;
const retainedWidthMs = defaultRetention[defaultRetention.length - 1].bucketSeconds * 1_000;
const alignedAt = (at: number, seconds: number) => Math.floor(at / (seconds * 1_000)) * seconds * 1_000;
// 秒级观测保留真实接收时间，跨过 24 小时后才折叠为分钟桶。
const rollupTiers = defaultRetention.slice(0, -1).map(({ maxAgeSeconds, bucketSeconds }, index) => ({ maxAgeSeconds,
  sourceSeconds: index === 0 ? 0 : bucketSeconds, targetSeconds: defaultRetention[index + 1].bucketSeconds,
  nextSeconds: defaultRetention[index + 2]?.bucketSeconds,
}));

type Metric = typeof metrics[number];
type Numeric = number | string;
type Aggregate = { sum: number; count: number; min: number; max: number };
type Metrics = Partial<Record<Metric, Aggregate>>;
type MetricColumns = Record<`${Metric}${'Sum' | 'Count' | 'Min' | 'Max'}`, Numeric | null>;
type TrendRow = MetricColumns & { at: Numeric; spanSeconds: number };
type RollupRow = MetricColumns & { bindingId: string; projectKey: string; rollupAt: Numeric };

const epoch = z.number().int().nonnegative();
const aggregate = z.object({ avg: z.number(), min: z.number().int(), max: z.number().int(), count: z.number().int().positive() }).nullable();
const trendPoint = z.object({ at: epoch, spanSeconds: z.number().int().positive(), running: aggregate, stopped: aggregate, unhealthy: aggregate });
export const dockerTrendQuery = monitoringWindowQuery.safeExtend({ project: z.string().regex(/^(?:compose|container):[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/u) });
export const dockerTrendResponse = z.object({ windowStart: epoch, windowEnd: epoch, points: z.array(trendPoint) });

function metricColumns(values: Record<Metric, number | null>) {
  const columns: Record<string, number | null> = {};
  for (const metric of metrics) {
    const value = values[metric];
    columns[`${metric}Sum`] = value ?? 0;
    columns[`${metric}Count`] = value === null ? 0 : 1;
    columns[`${metric}Min`] = value;
    columns[`${metric}Max`] = value;
  }
  return columns;
}

export async function storeDockerHistory(tx: DatabaseConnection, bindingId: string, snapshot: DockerSnapshot, at: number) {
  if (snapshot.availability !== 'available' || snapshot.truncated || !snapshot.containers.length) return;
  const groups = new Map<string, { running: number; stopped: number; unhealthy: number; stateKnown: boolean; healthKnown: boolean }>();
  const seen = new Set<string>();
  for (const row of snapshot.containers) {
    // 同一容器出现多次时快照身份不完整，不猜测哪个项目或状态可信。
    if (seen.has(row.containerId)) return;
    seen.add(row.containerId);
    const key = dockerProjectKey(row);
    const group = groups.get(key) ?? { running: 0, stopped: 0, unhealthy: 0, stateKnown: true, healthKnown: true };
    if (row.status === 'unknown') group.stateKnown = false;
    else if (row.status === 'running') group.running++;
    else group.stopped++;
    if (row.health === 'unknown') group.healthKnown = false;
    else if (row.health === 'unhealthy') group.unhealthy++;
    groups.set(key, group);
  }
  const rollupAt = alignedAt(at, rollupTiers[0].targetSeconds);
  const rows = [];
  // 项目缺失时不补零；单项状态未知时，仅省略该指标。
  for (const [projectKey, { running, stopped, unhealthy, stateKnown, healthKnown }] of groups) {
    if (!stateKnown && !healthKnown) continue;
    // 用小写十六进制保存键，区分大小写不同的容器名，不受数据库排序规则影响。
    rows.push({ bindingId, projectKey: Buffer.from(projectKey).toString('hex'), at, endsAt: at + 1, spanSeconds: 0, rollupAt,
      ...metricColumns({ running: stateKnown ? running : null, stopped: stateKnown ? stopped : null, unhealthy: healthKnown ? unhealthy : null }) });
  }
  if (rows.length) await tx.query.insertInto(history).values(rows).execute();
}

function currentHistory(tx: DatabaseConnection, serverId: string, now: number) {
  return tx.query.selectFrom(`${history} as history`)
    .innerJoin(`${targetCollection} as target`, 'target.bindingId', 'history.bindingId')
    .innerJoin(`${bindingCollection} as binding`, 'binding.id', 'history.bindingId')
    .where('target.serverId', '=', serverId).where('binding.status', '=', 'active')
    .whereRef('binding.serverId', '=', 'target.serverId')
    .where('history.endsAt', '>', now - retainedSeconds * 1_000).where('history.at', '<=', now);
}

export async function listDockerHistoryProjects(tx: DatabaseConnection, serverId: string, bindingId: string, now: number) {
  // 只补充前 128 个历史键；客户端仍列出本次快照中的全部项目。
  const keys = await currentHistory(tx, serverId, now).where('history.bindingId', '=', bindingId)
    .distinct().orderBy('history.projectKey').limit(projectCatalogLimit).pluck<string>('history.projectKey');
  return keys.map((key) => Buffer.from(key, 'hex').toString('utf8'));
}

function mergeMetrics(summary: Metrics, row: MetricColumns) {
  for (const metric of metrics) {
    const count = Number(row[`${metric}Count`]);
    if (!count) continue;
    const sum = Number(row[`${metric}Sum`]);
    const min = Number(row[`${metric}Min`]);
    const max = Number(row[`${metric}Max`]);
    const prior = summary[metric];
    if (prior) {
      prior.sum += sum;
      prior.count += count;
      prior.min = Math.min(prior.min, min);
      prior.max = Math.max(prior.max, max);
    } else summary[metric] = { sum, count, min, max };
  }
}

const present = (value?: Aggregate) => value ? { avg: value.sum / value.count, min: value.min, max: value.max, count: value.count } : null;

export async function readDockerHistory(tx: DatabaseConnection, serverId: string, projectKey: string, window: MonitoringWindow, now: number) {
  const { windowStart, windowEnd } = window;
  const start = Math.max(windowStart, now - retainedSeconds * 1_000);
  if (start >= windowEnd || start > now) return { ...window, points: [] };
  const display = chartWidths.find((seconds) => seconds * chartSlots * 1_000 >= windowEnd - windowStart) ?? chartWidths[chartWidths.length - 1];
  // 原始记录遵守精确的起止边界；已聚合旧桶不可拆开，仅在与窗口相交时读取。
  const rows = await currentHistory(tx, serverId, now).where('history.projectKey', '=', Buffer.from(projectKey).toString('hex'))
    .where('history.at', '>=', start - retainedWidthMs).where('history.at', '<', windowEnd).where('history.endsAt', '>', start)
    .select(trendColumns)
    .orderBy('history.at').orderBy('history.spanSeconds', 'desc').execute<TrendRow>();
  const groups: { at: number; spanSeconds: number; aggregates: Metrics }[] = [];
  for (const row of rows) {
    const spanSeconds = Math.max(display, row.spanSeconds);
    const at = alignedAt(Number(row.at), spanSeconds);
    const prior = groups.at(-1);
    // 分批迁移时，目标桶可能暂时同时存在未迁移的子桶；两者各记一次。
    const group = prior && at < prior.at + prior.spanSeconds * 1_000 ? prior : { at, spanSeconds, aggregates: {} };
    if (group !== prior) groups.push(group);
    mergeMetrics(group.aggregates, row);
  }
  return { ...window, points: groups.map(({ at, spanSeconds, aggregates }) => ({ at, spanSeconds,
    running: present(aggregates.running), stopped: present(aggregates.stopped), unhealthy: present(aggregates.unhealthy) })) };
}

async function rollup(tx: DatabaseConnection, tier: typeof rollupTiers[number], now: number, expires: number) {
  const { sourceSeconds, targetSeconds, nextSeconds, maxAgeSeconds } = tier;
  const ids = await tx.query.selectFrom(history).where('spanSeconds', '=', sourceSeconds)
    .where('rollupAt', '<', alignedAt(now - maxAgeSeconds * 1_000, targetSeconds)).where('endsAt', '>', expires)
    .orderBy('rollupAt').orderBy('id').limit(batchSize).pluck<Numeric>('id');
  if (!ids.length) return 0;
  const groups = await tx.query.selectFrom(history).where('id', 'in', ids)
    .select(({ fn }) => ['bindingId', 'projectKey', 'rollupAt', ...metrics.flatMap((metric) => [
      fn.sum(`${metric}Sum`).as(`${metric}Sum`), fn.sum(`${metric}Count`).as(`${metric}Count`),
      fn.min(`${metric}Min`).as(`${metric}Min`), fn.max(`${metric}Max`).as(`${metric}Max`),
    ])]).groupBy(['bindingId', 'projectKey', 'rollupAt']).execute<RollupRow>();
  const { deletedCount } = await tx.query.deleteFrom(history).where('id', 'in', ids).execute();
  if (deletedCount !== ids.length) throw new Error('Docker 历史在汇总期间发生变化。');
  // 允许同一目标桶的分批汇总片段；读趋势和上一级汇总都会合并片段。
  for (let i = 0; i < groups.length; i += insertBatchSize) {
    const rows = groups.slice(i, i + insertBatchSize).map(({ rollupAt, ...row }) => {
      const at = Number(rollupAt);
      return { ...row, at, spanSeconds: targetSeconds, endsAt: at + targetSeconds * 1_000, rollupAt: nextSeconds ? alignedAt(at, nextSeconds) : null };
    });
    await tx.query.insertInto(history).values(rows).execute();
  }
  return ids.length;
}

export async function compactDockerHistory(db: DatabaseManager, now: number) {
  const expires = now - retainedSeconds * 1_000;
  for (let i = 0; i < batchesPerRun; i++) {
    const more = await db.transaction(async (tx) => {
      const expiredIds = await tx.query.selectFrom(history).where('endsAt', '<=', expires)
        .orderBy('endsAt').limit(batchSize).pluck<Numeric>('id');
      if (expiredIds.length) await tx.query.deleteFrom(history).where('id', 'in', expiredIds).execute();
      let full = expiredIds.length === batchSize;
      for (const tier of rollupTiers) {
        if (await rollup(tx, tier, now, expires) === batchSize) full = true;
      }
      return full;
    });
    if (!more) break;
  }
}
