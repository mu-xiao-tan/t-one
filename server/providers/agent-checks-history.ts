import { randomUUID } from 'node:crypto';
import type { DatabaseConnection, DatabaseManager } from '@nocobase/db';
import { retentionDay, type MonitoringRetention } from '../../shared/monitoring-retention.js';
import type { MonitoringWindow } from '../../shared/monitoring-window.js';
import type { ResultView } from '../routes/agent-checks-schemas.js';
import { assignments, missingCheck, results } from './agent-checks.js';
import { readAgentDefaults } from './host-agent-defaults.js';

const buckets = 'infraAgentCheckBuckets';
const batchSize = 200;
const batchesPerRun = 16;
const bucketAt = (at: number, seconds: number) => Math.floor(at / (seconds * 1000)) * seconds * 1000;
const expiresBefore = (now: number, age: number, width: number) => bucketAt(now - age * 1000, width);
type BucketKey = { assignmentId: string; bindingId: string; revision: number; bucketSeconds: number; at: number };
type Counts = { success: number; failure: number; unknown: number; durationMin: number; durationMax: number; durationSum: number };
type BucketRow = BucketKey & Omit<Counts, 'durationSum'> & { id: string; durationSum: number | string };

const chartWidths = [10, 20, 30, 60, 120, 300, 600, 900, 1_800, 3_600, 7_200, 14_400, 21_600, 43_200, retentionDay] as const;
const chartSlots = 480;
const trendReadBatchSize = 4_096;
type TrendRow = Pick<BucketRow, 'bucketSeconds' | 'durationMin' | 'durationMax' | 'durationSum'> & {
  at: number | string; success: number | string; failure: number | string; unknown: number | string;
};

async function requireAssignmentId(tx: DatabaseConnection, checkId: string, serverId: string) {
  const assignmentId = await tx.query.selectFrom(assignments).select('id').where('checkId', '=', checkId).where('serverId', '=', serverId).value<string>('id');
  if (!assignmentId) throw missingCheck();
  return assignmentId;
}

async function mergeBucket(tx: DatabaseConnection, key: BucketKey, counts: Counts) {
  const previous = await tx.query.selectFrom(buckets).select(['id', 'success', 'failure', 'unknown', 'durationSum', 'durationMin', 'durationMax'])
    .where('assignmentId', '=', key.assignmentId).where('bindingId', '=', key.bindingId).where('revision', '=', key.revision)
    .where('bucketSeconds', '=', key.bucketSeconds).where('at', '=', key.at).executeTakeFirst<Omit<BucketRow, keyof BucketKey>>();
  if (!previous) {
    await tx.query.insertInto(buckets).values({ id: randomUUID(), ...key, endsAt: key.at + key.bucketSeconds * 1000, ...counts }).execute();
  } else {
    await tx.query.updateTable(buckets).set({
      success: previous.success + counts.success, failure: previous.failure + counts.failure, unknown: previous.unknown + counts.unknown,
      durationSum: Number(previous.durationSum) + counts.durationSum,
      durationMin: Math.min(previous.durationMin, counts.durationMin), durationMax: Math.max(previous.durationMax, counts.durationMax),
    }).where('id', '=', previous.id).execute();
  }
}

/** Call only after accepting a nonduplicate result, in the same device transaction. */
export async function storeCheckBucket(tx: DatabaseConnection, scope: Pick<BucketKey, 'assignmentId' | 'bindingId' | 'revision'>,
  now: number, status: ResultView['status'], durationMs: number) {
  const { checkRetention } = await readAgentDefaults(tx);
  const { bucketSeconds } = checkRetention[0];
  await mergeBucket(tx, { ...scope, bucketSeconds, at: bucketAt(now, bucketSeconds) }, {
    success: Number(status === 'up'), failure: Number(status === 'down'), unknown: Number(status === 'unknown'),
    durationMin: durationMs, durationMax: durationMs, durationSum: durationMs,
  });
}

export async function checkBucketHistory(tx: DatabaseConnection, checkId: string, serverId: string, page: number, pageSize: number, now = Date.now()) {
  const assignmentId = await requireAssignmentId(tx, checkId, serverId);
  const { checkRetention } = await readAgentDefaults(tx);
  const oldestAge = checkRetention.at(-1)!.maxAgeSeconds;
  const query = tx.query.selectFrom(buckets).where('assignmentId', '=', assignmentId)
    .where('at', '>', now - (oldestAge + 86_400) * 1000)
    .where('endsAt', '>', now - oldestAge * 1000);
  const [data, count] = await Promise.all([
    query.selectAll().orderBy('at', 'desc').orderBy('id', 'desc').offset((page - 1) * pageSize).limit(pageSize).execute<BucketRow>(),
    query.select(({ fn }) => [fn.countAll().as('total')]).executeTakeFirst<{ total: number | string }>(),
  ]);
  return { data: data.map(({ id, revision, at, bucketSeconds, success, failure, unknown, durationSum, durationMin, durationMax }) => ({
    id, revision, at: new Date(Number(at)).toISOString(), bucketSeconds, success, failure, unknown,
    duration: { avg: Number(durationSum) / (success + failure + unknown), min: durationMin, max: durationMax },
  })), meta: { page, pageSize, total: Number(count?.total ?? 0) } };
}

export async function checkTrendHistory(tx: DatabaseConnection, checkId: string, serverId: string, window: MonitoringWindow, now: number) {
  const assignmentId = await requireAssignmentId(tx, checkId, serverId);
  const { checkRetention } = await readAgentDefaults(tx);
  const { windowStart, windowEnd } = window;
  const start = Math.max(windowStart, now - checkRetention[checkRetention.length - 1].maxAgeSeconds * 1_000);
  const points: (Counts & { at: number; end: number; slot: number })[] = [];
  if (start < windowEnd && start <= now) {
    // 365 天窗口最多约 480 个对齐时隙；跨界旧桶不拆开，允许额外的点。
    const display = chartWidths.find((width) => width * 1_000 * chartSlots >= windowEnd - windowStart) ?? retentionDay;
    // 使用分派时间索引，分批读取。汇总同起点、同精度的修订或绑定，各自只贡献一次。
    const query = tx.query.selectFrom(buckets).where('assignmentId', '=', assignmentId).where('endsAt', '>', start)
      .where('at', '<', windowEnd).where('at', '<=', now)
      .select(({ fn }) => ['at', 'bucketSeconds', fn.sum('success').as('success'), fn.sum('failure').as('failure'),
        fn.sum('unknown').as('unknown'), fn.sum('durationSum').as('durationSum'),
        fn.min('durationMin').as('durationMin'), fn.max('durationMax').as('durationMax')])
      .groupBy(['at', 'bucketSeconds']).orderBy('at', 'asc').orderBy('bucketSeconds', 'desc').limit(trendReadBatchSize);
    let cursor: TrendRow | undefined;
    do {
      const next: TrendRow | undefined = cursor;
      const batch: TrendRow[] = await (next
        ? query.where('at', '>=', next.at).where((eb) => eb.or([
          eb('at', '>', next.at), eb('bucketSeconds', '<', next.bucketSeconds),
        ]))
        : query.where('at', '>', start - retentionDay * 1_000)).execute<TrendRow>();
      for (const row of batch) {
        const at = Number(row.at);
        const end = at + row.bucketSeconds * 1_000;
        const slot = bucketAt(at, display);
        const success = Number(row.success);
        const failure = Number(row.failure);
        const unknown = Number(row.unknown);
        if (success + failure + unknown === 0) continue;
        const durationSum = Number(row.durationSum);
        const { durationMin, durationMax } = row;
        const prior = points.at(-1);
        // 不切割跨界旧桶。只有完整落在同一展示时隙的桶或确实重叠的桶才合并。
        if (prior && (at < prior.end || (slot === prior.slot && end <= slot + display * 1_000))) {
          prior.end = Math.max(prior.end, end);
          prior.success += success;
          prior.failure += failure;
          prior.unknown += unknown;
          prior.durationSum += durationSum;
          prior.durationMin = Math.min(prior.durationMin, durationMin);
          prior.durationMax = Math.max(prior.durationMax, durationMax);
        } else {
          points.push({ at, end, slot, success, failure, unknown, durationSum, durationMin, durationMax });
        }
      }
      cursor = batch.length === trendReadBatchSize ? batch.at(-1) : undefined;
    } while (cursor);
  }
  return { ...window, points: points.map(({ at, end, success, failure, unknown, durationSum, durationMin, durationMax }) => ({
    at, bucketSeconds: (end - at) / 1_000, success, failure, unknown,
    duration: { avg: durationSum / (success + failure + unknown), min: durationMin, max: durationMax },
  })) };
}

async function deleteExpired(tx: DatabaseConnection, now: number, tiers: MonitoringRetention) {
  const ids = await tx.query.selectFrom(buckets).select('id').where('endsAt', '<=', now - tiers.at(-1)!.maxAgeSeconds * 1000)
    .orderBy('endsAt').limit(batchSize).pluck<string>('id');
  if (ids.length) await tx.query.deleteFrom(buckets).where('id', 'in', ids).execute();
  return ids.length;
}

async function rollover(tx: DatabaseConnection, now: number, tiers: MonitoringRetention) {
  for (let i = tiers.length - 2; i >= 0; i--) {
    const source = tiers[i];
    const destination = tiers[i + 1];
    if (source.bucketSeconds === destination.bucketSeconds) continue;
    const boundary = expiresBefore(now, source.maxAgeSeconds, destination.bucketSeconds);
    const expiredAt = now - tiers.at(-1)!.maxAgeSeconds * 1000;
    const width = destination.bucketSeconds;
    // Select only widths that fit completely into the destination; old custom resolutions may not nest.
    const widths = new Set<number>();
    for (let divisor = 1; divisor * divisor <= width; divisor++) {
      if (width % divisor) continue;
      if (divisor >= 5 && divisor < width) widths.add(divisor);
      if (width / divisor >= 5 && divisor > 1) widths.add(width / divisor);
    }
    if (!widths.size) continue;
    const rows = await tx.query.selectFrom(buckets).selectAll().where('bucketSeconds', 'in', [...widths])
      .where('at', '<', boundary).where('endsAt', '>', expiredAt).orderBy('at').limit(batchSize).execute<BucketRow>();
    if (!rows.length) continue;
    const grouped = new Map<string, { key: BucketKey; counts: Counts }>();
    for (const row of rows) {
      const { deletedCount } = await tx.query.deleteFrom(buckets).where('id', '=', row.id).execute();
      if (!deletedCount) continue;
      const { assignmentId, bindingId, revision, success, failure, unknown, durationMin, durationMax } = row;
      const bucketSeconds = destination.bucketSeconds;
      const at = bucketAt(Number(row.at), bucketSeconds);
      const handle = `${assignmentId}:${bindingId}:${revision}:${at}`;
      const group = grouped.get(handle);
      if (!group) {
        grouped.set(handle, { key: { assignmentId, bindingId, revision, bucketSeconds, at }, counts: {
          success, failure, unknown, durationMin, durationMax, durationSum: Number(row.durationSum),
        } });
      } else {
        const { counts } = group;
        counts.success += success; counts.failure += failure; counts.unknown += unknown;
        counts.durationSum += Number(row.durationSum);
        counts.durationMin = Math.min(counts.durationMin, durationMin);
        counts.durationMax = Math.max(counts.durationMax, durationMax);
      }
    }
    for (const { key, counts } of grouped.values()) await mergeBucket(tx, key, counts);
    if (grouped.size) return true;
  }
  return false;
}

export async function compactCheckHistory(db: DatabaseManager, now: number) {
  for (let i = 0; i < batchesPerRun; i++) {
    const worked = await db.transaction(async (tx) => {
      const { checkRetention } = await readAgentDefaults(tx);
      const cutoff = now - checkRetention[0].maxAgeSeconds * 1000;
      const expired = await tx.query.selectFrom(results).select('id').where('receivedAt', '<', cutoff)
        .orderBy('receivedAt').limit(batchSize).pluck<string>('id');
      if (expired.length) {
        await tx.query.updateTable(assignments).set({ latestId: null }).where('latestId', 'in', expired).execute();
        await tx.query.deleteFrom(results).where('id', 'in', expired).execute();
      }
      const deleted = await deleteExpired(tx, now, checkRetention);
      return await rollover(tx, now, checkRetention) || deleted === batchSize || expired.length === batchSize;
    });
    if (!worked) break;
  }
}
