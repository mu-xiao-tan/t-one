import { randomUUID } from 'node:crypto';
import { userAdministrationServiceToken } from '@nocobase/app-plugin-authentication';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { notificationServiceToken, notificationTemplateRegistryToken } from '@nocobase/app-plugin-notification/server';
import type { Application } from '@nocobase/app-server/application';
import { jobExecutorServiceToken } from '@nocobase/app-server/jobs';
import { databaseManagerToken, type DatabaseConnection, type DatabaseManager } from '@nocobase/db';
import type { ScheduleExecutor } from '@nocobase/jobs';
import { ServiceProvider } from '@nocobase/service-provider';
import { monitoringFreshMs, monitoringMinute, type MonitoringLive, type MonitoringPolicy } from '../routes/host-agent-monitoring-schemas.js';
import { compactDockerHistory } from './agent-docker-history.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import { compactMonitoring } from './host-agent-monitor-history.js';
import { monitoringAlertKinds, submitMonitoringAlerts } from './host-agent-monitor-alert-notification.js';

const states = 'infraHostMonitorAlertStates';
const liveCollection = 'infraHostMonitorLive';
const policies = 'infraHostMonitorPolicies';
const eventCollection = 'infraHostMonitorEvents';
const requiredObservations = 3;
// An absent minute breaks the streak; this window still tolerates ordinary scheduling jitter.
const maxObservationGapMs = 2 * monitoringMinute;
const scanPageSize = 100;

const metricFields = {
  cpu: 'cpuPercent', memory: 'memoryPercent', disk: 'rootDiskPercent',
} as const;
type AlertState = {
  key: string; state: 'normal' | 'fault'; streak: number; observedAt: number | string | bigint; revision: number;
  checkStartedAt?: number | string | bigint | null;
};
type Observation = 'normal' | 'fault' | 'unknown';
type BindingKey = { serverId: string; bindingId: string };
type Live = Pick<MonitoringLive, 'at' | 'resources' | 'processes' | 'probes'>;

function classifyMonitoring(policy: MonitoringPolicy, live: Live): Map<string, Observation> {
  const observations = new Map<string, Observation>();
  for (const metric of ['cpu', 'memory', 'disk'] as const) {
    const threshold = policy.thresholds[metric];
    if (threshold === null) continue;
    const value = live.resources?.[metricFields[metric]];
    observations.set(metric, value == null ? 'unknown' : value >= threshold ? 'fault' : 'normal');
  }
  const tracked = new Map(live.processes.tracked.map(({ name, state }) => [name, state]));
  for (const name of policy.processNames) {
    const state = tracked.get(name);
    observations.set(`process:${name}`, state === 'running' ? 'normal'
      : state === 'stopped' && live.processes.complete ? 'fault' : 'unknown');
  }
  const probes = new Map(live.probes.map((probe) => [probe.url, probe]));
  for (const url of policy.probeUrls) {
    const probe = probes.get(url);
    observations.set(`probe:${url}`, !probe || probe.error === 'blocked' ? 'unknown'
      : probe.error === 'unreachable' ? 'fault' : probe.status === null ? 'unknown'
      : probe.status >= 200 && probe.status < 300 ? 'normal' : 'fault');
  }
  return observations;
}

async function recordEvent(tx: DatabaseConnection, binding: BindingKey, key: string,
  state: 'fault' | 'recovered', at: number, notify: boolean) {
  await tx.query.insertInto(eventCollection).values({ id: randomUUID(), ...binding, key, state, at, notify, delivered: false }).execute();
}

async function saveState(tx: DatabaseConnection, binding: BindingKey, previous: AlertState | undefined,
  values: AlertState) {
  if (previous) {
    await tx.query.updateTable(states).set(values).where('bindingId', '=', binding.bindingId).where('key', '=', values.key).execute();
  } else {
    await tx.query.insertInto(states).values({ ...binding, ...values }).execute();
  }
}

/** Call in the ingest transaction, once per accepted, fresh, monotonic live observation; never on backfill. */
export async function recordMonitoringAlerts(tx: DatabaseConnection,
  { serverId, bindingId, policy, live, receivedAt, previousObservationAt }: BindingKey & {
    policy: MonitoringPolicy; live: Live; receivedAt: number; previousObservationAt?: number;
  }) {
  const observed = classifyMonitoring(policy, live);
  const previous = await tx.query.selectFrom(states).where('bindingId', '=', bindingId).where('key', '!=', 'offline').where('key', 'not like', 'check:%')
    .select(['key', 'state', 'streak', 'observedAt', 'revision']).execute<AlertState>();
  const priorByKey = new Map(previous.map((row) => [row.key, row]));
  const removed = previous.filter(({ key }) => !observed.has(key)).map(({ key }) => key);
  if (removed.length) {
    // Removing a monitor retires it; it does not prove recovery.
    await tx.query.deleteFrom(states).where('bindingId', '=', bindingId).where('key', 'in', removed).execute();
  }
  const binding = { serverId, bindingId };
  const freshPredecessor = previousObservationAt === undefined || (
    live.at - previousObservationAt < maxObservationGapMs && receivedAt - previousObservationAt < monitoringFreshMs
  );
  for (const [key, observation] of observed) {
    const prior = priorByKey.get(key);
    let state = prior?.state ?? 'normal';
    const priorStreak = freshPredecessor && prior?.revision === policy.revision && receivedAt - Number(prior.observedAt) < monitoringFreshMs
      ? prior.streak : 0;
    let streak = 0;
    if (state === 'normal' && observation === 'fault') streak = Math.max(0, priorStreak) + 1;
    if (state === 'fault' && observation === 'normal') streak = Math.min(0, priorStreak) - 1;
    if (Math.abs(streak) === requiredObservations) {
      state = streak > 0 ? 'fault' : 'normal';
      await recordEvent(tx, binding, key, state === 'fault' ? 'fault' : 'recovered', receivedAt, policy.notify);
      streak = 0;
    }
    if (!streak && state === (prior?.state ?? 'normal') && !prior?.streak) continue;
    await saveState(tx, binding, prior, { key, state, streak, observedAt: receivedAt, revision: policy.revision });
  }
}

function checkState(tx: DatabaseConnection, bindingId: string, key: string) {
  return tx.query.selectFrom(states).where('bindingId', '=', bindingId).where('key', '=', key)
    .select(['key', 'state', 'streak', 'observedAt', 'revision', 'checkStartedAt']).executeTakeFirst<AlertState>();
}

export async function recordIndependentCheckAlert(tx: DatabaseConnection, input: BindingKey & {
  assignmentId: string; revision: number; status: 'up' | 'down' | 'unknown'; receivedAt: number; maxGapMs: number; notify: boolean;
}) {
  const { serverId, bindingId, assignmentId, revision, status, receivedAt, maxGapMs, notify } = input;
  const key = `check:${assignmentId}`;
  const prior = await checkState(tx, bindingId, key);
  if (prior && receivedAt <= Number(prior.observedAt)) return;
  let state = prior?.state ?? 'normal';
  const changing = state === 'normal' ? status === 'down' : status === 'up';
  const contiguous = prior?.revision === revision && prior.checkStartedAt != null && receivedAt - Number(prior.observedAt) <= maxGapMs;
  let startedAt = changing ? contiguous ? Number(prior.checkStartedAt) : receivedAt : null;
  let streak = changing ? contiguous ? prior.streak + 1 : 1 : 0;
  const binding = { serverId, bindingId };
  // 加快探测只增加数据点，不缩短原先的故障确认时间。
  if (startedAt !== null && streak >= requiredObservations && receivedAt - startedAt >= 2 * monitoringMinute) {
    state = state === 'normal' ? 'fault' : 'normal';
    await recordEvent(tx, binding, key, state === 'fault' ? 'fault' : 'recovered', receivedAt, notify);
    startedAt = null;
    streak = 0;
  }
  if (prior || streak) await saveState(tx, binding, prior, { key, state, streak, observedAt: receivedAt, revision, checkStartedAt: startedAt });
}

export async function handoffIndependentCheckAlert(tx: DatabaseConnection, input: BindingKey & {
  assignmentId: string; revision: number; legacyKey: string; receivedAt: number;
}) {
  const { serverId, bindingId, assignmentId, legacyKey, revision, receivedAt } = input;
  const key = `check:${assignmentId}`;
  const [legacy, prior] = await Promise.all([checkState(tx, bindingId, legacyKey), checkState(tx, bindingId, key)]);
  if (legacy?.state !== 'fault') return;
  await saveState(tx, { serverId, bindingId }, prior, { key, state: 'fault', streak: 0, revision, observedAt: receivedAt, checkStartedAt: null });
}

export async function removeIndependentCheckAlertStates(tx: DatabaseConnection, assignmentIds: readonly string[]) {
  if (assignmentIds.length) await tx.query.deleteFrom(states).where('key', 'in', assignmentIds.map((id) => `check:${id}`)).execute();
}

function offlineState(tx: DatabaseConnection, bindingId: string) {
  return tx.query.selectFrom(states).where('bindingId', '=', bindingId).where('key', '=', 'offline')
    .select(['key', 'state', 'streak', 'observedAt', 'revision']).executeTakeFirst<AlertState>();
}

async function offlineEvent(tx: DatabaseConnection, binding: BindingKey, state: 'fault' | 'recovered', at: number) {
  const policy = await tx.repository<Pick<MonitoringPolicy, 'notify'> & { serverId: string }>(policies).findOne({
    filter: { serverId: binding.serverId }, select: (select) => select.fields('notify'),
  });
  await recordEvent(tx, binding, 'offline', state, at, policy?.notify === true);
}

function offlineAfter(intervalSeconds: number) {
  return intervalSeconds * 1_000 * requiredObservations;
}

/** 仅在有效绑定成功接收心跳后，在同一事务内调用。 */
export async function recordMonitoringHeartbeat(tx: DatabaseConnection,
  { serverId, bindingId, receivedAt, previousLastSeen, previousIntervalSeconds }: BindingKey & {
    receivedAt: number; previousLastSeen: string | Date | null; previousIntervalSeconds: number | null;
  }) {
  const prior = await offlineState(tx, bindingId);
  if (prior?.state !== 'fault') return;
  const lastSeen = previousLastSeen == null ? NaN : new Date(previousLastSeen).getTime();
  const previousObservation = Number(prior.observedAt);
  if (receivedAt <= previousObservation || (Number.isFinite(lastSeen) && receivedAt <= lastSeen)) return;
  const consecutive = previousIntervalSeconds !== null && receivedAt - lastSeen < offlineAfter(previousIntervalSeconds);
  const streak = (consecutive && lastSeen === previousObservation ? prior.streak : 0) - 1;
  const recovered = streak === -requiredObservations;
  const binding = { serverId, bindingId };
  if (recovered) await offlineEvent(tx, binding, 'recovered', receivedAt);
  await saveState(tx, binding, prior, {
    key: 'offline', state: recovered ? 'normal' : 'fault', streak: recovered ? 0 : streak,
    observedAt: receivedAt, revision: 0,
  });
}

/** Staleness breaks pending streaks, not confirmed faults. Offline depends on the binding, not monitor uploads. */
export async function scanMonitoringAlerts(db: DatabaseManager, now: number) {
  await db.query().updateTable(states).set({ streak: 0 }).where('key', '!=', 'offline').where('key', 'not like', 'check:%')
    .where('streak', '!=', 0).where('observedAt', '<=', now - monitoringFreshMs).execute();
  type Candidate = BindingKey & { lastSeen: string | Date; effectiveIntervalSeconds: number };
  let cursor = '';
  for (;;) {
    const candidates = await db.query().selectFrom(`${liveCollection} as live`)
      .innerJoin(`${bindingCollection} as binding`, 'live.bindingId', 'binding.id')
      .leftJoin(`${states} as alert`, (join) => join.onRef('alert.bindingId', '=', 'binding.id').on('alert.key', '=', 'offline'))
      .where('binding.status', '=', 'active')
      .whereRef('binding.activeServerId', '=', 'live.serverId').where('binding.effectiveIntervalSeconds', '>', 0)
      .where('binding.lastSeen', '<=', new Date(now - offlineAfter(5)).toISOString())
      .where((eb) => eb.or([eb('alert.state', 'is', null), eb('alert.state', '=', 'normal'), eb('alert.streak', '!=', 0)]))
      .where('live.bindingId', '>', cursor).orderBy('live.bindingId').limit(scanPageSize)
      .select(['live.bindingId', 'live.serverId', 'binding.lastSeen', 'binding.effectiveIntervalSeconds']).execute<Candidate>();
    for (const { bindingId, serverId, lastSeen, effectiveIntervalSeconds } of candidates) {
      const lastSeenMs = new Date(lastSeen).getTime();
      if (!Number.isFinite(lastSeenMs) || now - lastSeenMs < offlineAfter(effectiveIntervalSeconds)) continue;
      await db.transaction(async (tx) => {
        // Claim the same row heartbeat/revocation writes. A newer receipt, replacement, or revoke invalidates the scan.
        const claimed = await tx.query.updateTable(bindingCollection).set({ lastSeen }).where('id', '=', bindingId)
          .where('activeServerId', '=', serverId).where('status', '=', 'active')
          .where('lastSeen', '=', lastSeen).where('effectiveIntervalSeconds', '=', effectiveIntervalSeconds).execute();
        if (!claimed.updatedCount) return;
        const prior = await offlineState(tx, bindingId);
        if (prior?.state === 'fault' && !prior.streak) return;
        const binding = { serverId, bindingId };
        if (prior?.state !== 'fault') await offlineEvent(tx, binding, 'fault', now);
        await saveState(tx, binding, prior, { key: 'offline', state: 'fault', streak: 0, observedAt: now, revision: 0 });
      });
    }
    const last = candidates.at(-1);
    if (!last || candidates.length < scanPageSize) break;
    cursor = last.bindingId;
  }
}

export default class HostAgentMonitoringAlertsProvider extends ServiceProvider<Application> {
  readonly name = 'app/host-agent-monitoring';
  private executor?: ScheduleExecutor;
  private releaseKinds: (() => void)[] = [];

  override async boot(): Promise<void> {
    const registry = this.app.container.resolve(notificationTemplateRegistryToken);
    this.releaseKinds = monitoringAlertKinds.map((kind) => registry.register(kind));
  }

  override async start(): Promise<void> {
    const { container } = this.app;
    const db = container.resolve(databaseManagerToken);
    const authz = container.resolve(authorizationToken);
    const notifications = container.resolve(notificationServiceToken);
    const users = container.resolve(userAdministrationServiceToken);
    this.executor = container.resolve(jobExecutorServiceToken).getScheduleExecutor('t-one-host-monitoring');
    await this.executor.addJob({
      name: 'scan-alerts', options: { every: 15_000 }, payload: {},
      execute: async ({ runAt, signal }) => {
        await scanMonitoringAlerts(db, runAt.getTime());
        signal.throwIfAborted();
        await submitMonitoringAlerts(db, authz, users, notifications);
      },
    });
    await this.executor.addJob({
      name: 'compact-history', options: { cron: '* * * * *', tz: 'UTC' }, payload: {},
      execute: ({ runAt }) => compactMonitoring(db, runAt.getTime()),
    });
    await this.executor.addJob({
      name: 'compact-docker-history', options: { every: 60_000 }, payload: {},
      execute: ({ runAt }) => compactDockerHistory(db, runAt.getTime()),
    });
    await this.executor.setup();
  }

  override async shutdown(): Promise<void> {
    try {
      await this.executor?.shutdown();
    } finally {
      for (const release of this.releaseKinds.splice(0)) release();
    }
  }
}
