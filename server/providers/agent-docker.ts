import { randomUUID } from 'node:crypto';
import { authorizationToken, defineDatabasePermission } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { ApiError } from '@nocobase/app-server/router';
import { defineCompositeResource } from '@nocobase/authorization/core';
import { databaseManagerToken, type DatabaseConnection, type DatabaseManager, type RepositoryRecord } from '@nocobase/db';
import { createRepositoryLifecycleStore, lifecycleDescriptionView, LifecycleRuntime, type LifecycleActor } from '@nocobase/lifecycle';
import { createServiceToken, ServiceProvider, type ServiceToken } from '@nocobase/service-provider';
import { inventory } from '../../shared/inventory.js';
import type { DockerConfirm, DockerConfirmUpdates, DockerContainer, DockerJobStatus, DockerResult, DockerSnapshot, DockerWindow } from '../routes/agent-docker-schemas.js';
import { listDockerHistoryProjects, storeDockerHistory } from './agent-docker-history.js';
import { dockerJobCollection, dockerLifecycle } from './agent-docker-lifecycle.js';
import { dockerAutoDeadline, validDockerWindow } from './agent-docker-policy.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import { targetCollection } from './host-agent-state.js';
import { missing } from './inventory-validation.js';

export const agentDockerResource = 'infraBook.agentDocker';
const snapshotCollection = 'infraAgentDockerSnapshots';
const policyCollection = 'infraAgentDockerPolicies';
const policyAuditCollection = 'infraAgentDockerPolicyAudit';
const freshnessMs = 3 * 60_000;
const manualWaitMs = 10 * 60_000;
const dispatchMs = 10 * 60_000;
// 领取截止前的镜像拉取，加上切换、回退和下一次设备上报的时间。
const batchSlotMs = 20 * 60_000;
const boundedQueue = 16;

export function dockerError(status: ConstructorParameters<typeof ApiError>[0]['status'], reason: string, message: string) {
  return new ApiError({ status, reason, domain: 'agentDocker', message });
}

const changed = () => dockerError('ABORTED', 'AGENT_DOCKER_CHANGED', 'The observed Docker target or its eligibility changed. Refresh before confirming.');

type Device = { serverId: string; bindingId: string; os: string | null };
type Snapshot = RepositoryRecord & DockerSnapshot & { serverId: string; bindingId: string; observedAt: string; revision: number };
type Policy = RepositoryRecord & { serverId: string; bindingId: string; target: string; window: DockerWindow | null };
type Job = RepositoryRecord & DockerConfirm & {
  id: string; serverId: string; bindingId: string; target: string; name: string; mode: 'manual' | 'auto';
  status: DockerJobStatus; requestedAt: string; statusChangedAt: string; deadline: string; reason: DockerResult['reason'];
};
const publicJob = ({ id, serverId, target, name, containerId, sourceId, digest, mode, status, reason, requestedAt, statusChangedAt, deadline }: Job) => ({
  id, serverId, target, name, containerId, sourceId, digest, mode, status, reason, requestedAt, statusChangedAt, deadline,
  unconfirmed: status === 'updating' && Date.now() - Date.parse(statusChangedAt) >= 15 * 60_000,
});
type JobClaim = Pick<Job, 'id' | 'target' | 'containerId' | 'sourceId' | 'digest' | 'deadline'>;
const claim = ({ id, target, containerId, sourceId, digest, deadline }: JobClaim) => ({ id, target, containerId, sourceId, digest, deadline });
const snapshotFor = (tx: DatabaseConnection, serverId: string) => tx.repository<Snapshot>(snapshotCollection).findOne({ filter: { serverId } });
const jobs = (tx: DatabaseConnection) => tx.repository<Job>(dockerJobCollection);
const windowFor = (tx: DatabaseConnection, device: Pick<Device, 'serverId' | 'bindingId'>, target: string) => tx.repository<Policy>(policyCollection).findOne({ filter: { ...device, target } });

function matches(row: DockerContainer, input: DockerConfirm) {
  return row.eligibility === 'eligible' && row.containerId === input.containerId && row.sourceId === input.sourceId && row.remoteDigest === input.digest;
}

async function activeBinding(tx: DatabaseConnection, serverId: string) {
  const entry = await tx.query.selectFrom(`${targetCollection} as target`)
    .innerJoin(`${bindingCollection} as binding`, 'target.bindingId', 'binding.id')
    .where('target.serverId', '=', serverId).where('binding.status', '=', 'active')
    .select(['binding.id', 'binding.os']).executeTakeFirst<{ id: string; os: string | null }>();
  return entry;
}

export class AgentDocker {
  private readonly runtime: LifecycleRuntime;

  constructor(private readonly db: DatabaseManager) {
    this.runtime = new LifecycleRuntime({ store: createRepositoryLifecycleStore(db) });
    this.runtime.register(dockerLifecycle);
  }

  definition() { return lifecycleDescriptionView(this.runtime, dockerLifecycle.name); }

  async read(serverId: string) {
    const tx = this.db.connection();
    const binding = await activeBinding(tx, serverId);
    const snapshot = binding && await snapshotFor(tx, serverId);
    const now = Date.now();
    const historicalProjects = binding && await listDockerHistoryProjects(tx, serverId, binding.id, now);
    const current = snapshot && snapshot.bindingId === binding?.id ? snapshot : null;
    if (!current) return { availability: binding?.os === 'windows' ? 'unsupported' : 'notReported', observedAt: null, stale: false, truncated: false, containers: [], historicalProjects };
    const policies = current.containers.length ? await tx.repository<Policy>(policyCollection).findMany({
      filter: (f) => f.and([f.string('serverId').eq(serverId), f.string('bindingId').eq(current.bindingId),
        f.or(current.containers.map(({ target }) => f.string('target').eq(target)))]),
    }) : [];
    const windows = new Map(policies.map(({ target, window }) => [target, window]));
    return {
      availability: current.availability, observedAt: current.observedAt, truncated: current.truncated,
      stale: now - Date.parse(current.observedAt) >= freshnessMs, historicalProjects,
      containers: current.containers.map((row) => ({ ...row, window: windows.get(row.target) ?? null })),
    };
  }

  private async lockSnapshot(tx: DatabaseConnection, snapshot: Snapshot, updates: Partial<Snapshot> = {}) {
    const { updatedCount } = await tx.repository<Snapshot>(snapshotCollection).updateMany({
      filter: { serverId: snapshot.serverId, revision: snapshot.revision },
      values: { ...updates, revision: snapshot.revision + 1 },
    });
    if (updatedCount !== 1) throw changed();
  }

  private async browserSnapshot(tx: DatabaseConnection, serverId: string) {
    const binding = await activeBinding(tx, serverId);
    const snapshot = await snapshotFor(tx, serverId);
    if (!snapshot || snapshot.bindingId !== binding?.id || binding.os !== 'linux' || snapshot.availability !== 'available' ||
        Date.now() - Date.parse(snapshot.observedAt) >= freshnessMs) throw changed();
    // 同一快照的设备领取、策略改动和人工确认不能跨事务竞争成功。
    await this.lockSnapshot(tx, snapshot);
    return { snapshot, device: { serverId, bindingId: binding.id } };
  }

  async policy(tx: DatabaseConnection, serverId: string, target: string, window: DockerWindow | null, actor: LifecycleActor) {
    if (window && !validDockerWindow(window)) throw dockerError('INVALID_ARGUMENT', 'AGENT_DOCKER_WINDOW_INVALID', 'Provide a valid time zone and distinct start and end times.');
    let device: Pick<Device, 'serverId' | 'bindingId'>;
    if (window) {
      const record = await this.browserSnapshot(tx, serverId);
      const row = record.snapshot.containers.find((item) => item.target === target);
      if (!row || !['eligible', 'upToDate'].includes(row.eligibility)) throw changed();
      device = record.device;
    } else {
      // 即使容器被移除、名单撤销或报告过期，也允许撤销本绑定的自动授权。
      const snapshot = await snapshotFor(tx, serverId);
      const binding = await activeBinding(tx, serverId);
      if (!snapshot || snapshot.bindingId !== binding?.id) throw changed();
      device = { serverId, bindingId: binding.id };
      if (!await windowFor(tx, device, target)) return;
      await this.lockSnapshot(tx, snapshot);
    }
    const filter = { ...device, target };
    const repository = tx.repository<Policy>(policyCollection);
    if (window) await repository.upsertOne({ filter, create: { ...filter, window }, update: { window } });
    else await repository.deleteMany({ filter });
    await tx.repository(policyAuditCollection).createOne({ values: { ...filter, window, actorId: actor.id, at: new Date().toISOString() } });
  }

  private async queue(tx: DatabaseConnection, row: DockerContainer, candidate: DockerConfirm, device: Pick<Device, 'serverId' | 'bindingId'>,
    mode: 'manual' | 'auto', actor: LifecycleActor, now: Date, deadline: Date) {
    const id = randomUUID();
    await this.runtime.create(dockerLifecycle.name, { id, ...device, ...candidate, name: row.name, target: row.target, mode,
      requestedAt: now.toISOString(), deadline: deadline.toISOString(), reason: null }, { actor, transaction: tx });
    return id;
  }

  async confirm(tx: DatabaseConnection, serverId: string, target: string, candidate: DockerConfirm, actor: LifecycleActor) {
    const [id] = await this.confirmTargets(tx, serverId, [{ target, ...candidate }], actor, false);
    return id;
  }

  confirmUpdates(tx: DatabaseConnection, serverId: string, { targets }: DockerConfirmUpdates, actor: LifecycleActor) {
    return this.confirmTargets(tx, serverId, targets, actor, true);
  }

  private async confirmTargets(tx: DatabaseConnection, serverId: string, targets: DockerConfirmUpdates['targets'], actor: LifecycleActor, batch: boolean) {
    const { snapshot, device } = await this.browserSnapshot(tx, serverId);
    const active = await jobs(tx).findMany({ filter: (f) => f.and([f.string('serverId').eq(serverId), f.string('bindingId').eq(device.bindingId),
      f.or([f.string('status').eq('waiting'), f.string('status').eq('updating')])]), limit: boundedQueue + 1 });
    const byTarget = new Map(active.map((job) => [job.target, job]));
    const rows = new Map(snapshot.containers.map((row) => [row.target, row]));
    let added = 0;
    const confirmed = targets.map(({ target, ...candidate }) => {
      const row = rows.get(target);
      if (!row || !matches(row, candidate)) throw changed();
      const job = byTarget.get(target);
      if (job) {
        if (job.containerId !== candidate.containerId || job.sourceId !== candidate.sourceId || job.digest !== candidate.digest) throw changed();
      } else {
        added++;
      }
      return { row, candidate, job };
    });
    const waiting = active.filter(({ status }) => status === 'waiting').length;
    if (waiting + added > boundedQueue) throw dockerError('FAILED_PRECONDITION', 'AGENT_DOCKER_QUEUE_FULL', 'The device update queue is full.');
    const now = new Date();
    // 同批记录沿用现有队列顺序，最晚领取的记录也要有完整执行时间。
    const predecessors = batch && added ? active.length + added - 1 : 0;
    const deadline = new Date(now.getTime() + manualWaitMs + predecessors * batchSlotMs);
    const ids: string[] = [];
    for (const { row, candidate, job } of confirmed) {
      ids.push(job?.id ?? await this.queue(tx, row, candidate, device, 'manual', actor, now, deadline));
    }
    return ids;
  }

  async sync(tx: DatabaseConnection, device: Device, snapshot: DockerSnapshot | undefined) {
    if (!snapshot) return { job: null, candidateImage: true as const, imageCheck: true as const }; // 能力协商不发放或清理任务。
    const { serverId, bindingId } = device;
    const now = new Date();
    const previous = await snapshotFor(tx, serverId);
    const input: DockerSnapshot = device.os === null ? { availability: 'disabled', containers: [], truncated: false }
      : device.os === 'linux' ? snapshot : { availability: 'unsupported', containers: [], truncated: false };
    const values = { ...input, bindingId, observedAt: now.toISOString() };
    if (previous) await this.lockSnapshot(tx, previous, values);
    else await tx.repository<Snapshot>(snapshotCollection).createOne({ values: { serverId, ...values, revision: 0 } });
    if (device.os !== 'linux') return { job: null };
    await storeDockerHistory(tx, bindingId, input, now.getTime());
    const actor = { id: `device:${bindingId}`, system: true };
    const filter = { serverId, bindingId };
    const current = await jobs(tx).findOne({ filter: { ...filter, status: 'updating' } });
    if (current) return { job: claim(current) }; // 不推断执行超时等于失败；由本机日志进行恢复。
    const pending = await jobs(tx).findMany({ filter: { ...filter, status: 'waiting' }, sort: (s) => [s.field('requestedAt').asc(), s.field('id').asc()], limit: boundedQueue });
    const rows = new Map(input.containers.map((row) => [row.target, row]));
    for (const job of pending) {
      const row = rows.get(job.target);
      const awaitingDigest = row?.eligibility === 'digestUnavailable' && row.containerId === job.containerId && row.sourceId === job.sourceId;
      if (Date.parse(job.deadline) <= now.getTime() || (input.availability === 'available' && !awaitingDigest &&
          (row ? !matches(row, job) : !input.truncated))) {
        await this.finish(tx, job, { id: job.id, status: 'expired', reason: 'expired' }, actor);
      } else if (row && matches(row, job)) {
        return { job: await this.dispatch(tx, job, actor, new Date(Math.min(Date.parse(job.deadline), now.getTime() + dispatchMs))) };
      }
    }
    for (const row of input.containers) {
      if (row.eligibility !== 'eligible' || !row.remoteDigest) continue;
      const deadline = dockerAutoDeadline((await windowFor(tx, filter, row.target))?.window ?? null, now);
      if (!deadline || deadline.getTime() - now.getTime() < 5_000) continue;
      const candidate = { containerId: row.containerId, sourceId: row.sourceId, digest: row.remoteDigest };
      // 自动任务对相同源镜像和目标摘要只尝试一次；失败后由人确认，避免循环重启。
      if (await jobs(tx).exists({ filter: { ...filter, target: row.target, sourceId: row.sourceId, digest: row.remoteDigest } })) continue;
      const id = await this.queue(tx, row, candidate, filter, 'auto', { id: 'system:docker-policy', system: true }, now, deadline);
      return { job: await this.dispatch(tx, { id, ...candidate, target: row.target }, actor, deadline) };
    }
    return { job: null };
  }

  private async dispatch(tx: DatabaseConnection, job: Omit<JobClaim, 'deadline'>, actor: LifecycleActor, deadline: Date) {
    const value = deadline.toISOString();
    await this.runtime.fire(dockerLifecycle.name, job.id, 'claim', { actor, transaction: tx });
    await jobs(tx).updateOne({ filter: { id: job.id }, values: { deadline: value } });
    return claim({ ...job, deadline: value });
  }

  private async finish(tx: DatabaseConnection, job: Job, report: DockerResult, actor: LifecycleActor) {
    await this.runtime.fire(dockerLifecycle.name, job.id, report.status === 'expired' ? 'expire' : report.status, { actor, transaction: tx });
    await jobs(tx).updateOne({ filter: { id: job.id }, values: { reason: report.reason } });
  }

  async report(tx: DatabaseConnection, device: Device, report: DockerResult) {
    const job = await jobs(tx).findOne({ filter: { id: report.id, serverId: device.serverId, bindingId: device.bindingId } });
    if (!job) throw missing();
    if (job.status === report.status && job.reason === report.reason) return;
    if (job.status !== 'updating') throw changed();
    await this.finish(tx, job, report, { id: `device:${device.bindingId}`, system: true });
  }

  async history(page: number, pageSize: number, serverId?: string) {
    const repository = jobs(this.db.connection());
    const filter = serverId ? { serverId } : undefined;
    const [rows, total] = await Promise.all([
      repository.findMany({ filter, sort: (s) => [s.field('requestedAt').desc(), s.field('id').desc()], limit: pageSize, offset: (page - 1) * pageSize }),
      repository.count({ filter }),
    ]);
    return { data: rows.map(publicJob), meta: { page, pageSize, total } };
  }

  async execution(id: string, serverId?: string) {
    const filter = serverId ? { id, serverId } : { id };
    const job = await jobs(this.db.connection()).findOne({ filter });
    if (!job) throw missing();
    const history = await this.db.query().selectFrom('lifecycleTransitions').where('lifecycle', '=', dockerLifecycle.name).where('recordId', '=', id)
      .select(['transition', 'from', 'to', 'actorId', 'at']).orderBy('version').execute();
    return { ...publicJob(job), history };
  }
}

export const agentDockerToken: ServiceToken<AgentDocker> = createServiceToken('app/agent-docker');

export default class AgentDockerProvider extends ServiceProvider<Application> {
  readonly name = 'app/agent-docker';

  override register(): void {
    this.app.container.singleton(agentDockerToken, () => new AgentDocker(this.app.container.resolve(databaseManagerToken)));
  }

  override boot(): Promise<void> {
    const authz = this.app.container.resolve(authorizationToken);
    const servers = defineDatabasePermission((permission) => permission.collection(inventory.servers.collection).read(['id']));
    const resource = defineCompositeResource(agentDockerResource, (definition) => definition.title({ key: 'agentDocker.title', ns: 't-one' })
      .action('update', (action) => action.title({ key: 'agentDocker.permission.title', ns: 't-one' }).grant('servers', servers)));
    authz.ui.place(authz.compositeResources.define(resource), { section: 'infraBook.inventory' });
    return Promise.resolve();
  }
}
