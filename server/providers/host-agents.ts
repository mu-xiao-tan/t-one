import { randomUUID } from 'node:crypto';
import { isUniqueConstraintViolation, type DatabaseConnection, type DatabaseManager } from '@nocobase/db';
import { createRepositoryLifecycleStore, lifecycleDescriptionView, LifecycleRuntime, type LifecycleActor } from '@nocobase/lifecycle';
import { agentUpdateChannel } from '../../shared/host-agent-update.js';
import type { MonitoringWindow } from '../../shared/monitoring-window.js';
import { readAgentDefaults, saveAgentDefaults, type agentDefaultsInput } from './host-agent-defaults.js';
import type { z } from 'zod';
import { bindingCollection, bindingLifecycle, updateCollection, updateLifecycle } from './host-agent-lifecycles.js';
import { applyAgentInventory } from './host-agent-inventory.js';
import type { MonitoringBatch, MonitoringInput } from '../routes/host-agent-monitoring-schemas.js';
import { recordMonitoringHeartbeat } from './host-agent-monitor-alerts.js';
import { monitoringPolicyFor, readMonitoring, setMonitoringPolicy, storeMonitoring } from './host-agent-monitoring.js';
import {
  agentError, auditCollection, digest, invalidCredential, inviteLifetimeMs,
  maxConfigRevision, secret, summarize, targetCollection, type Audit, type AuditAction, type Binding,
  type Heartbeat, type ResultReport, type Summary, type Target, type Update,
} from './host-agent-state.js';

const bindingFields = ['id', 'serverId', 'inviteExpiresAt', 'status', 'lifecycleVersion', 'lastSeen', 'version', 'os', 'arch', 'build', 'appliedRevision', 'effectiveIntervalSeconds', 'previewUpdates'] as const;
const bindingDetailFields = [
  ...bindingFields, 'resourceCpuPercent', 'resourceMemoryPercent', 'resourceRootDiskPercent', 'resourceReportedAt', 'resourceExpiresAt',
  'inventoryProfileReportedAt',
] as const;
const summaryFields = ['target.serverId', 'binding.status', 'binding.version', 'binding.lastSeen', 'binding.effectiveIntervalSeconds', 'binding.previewUpdates'] as const;

const stateConflict = () => agentError('ABORTED', 'HOST_AGENT_STATE_CHANGED', 'The host Agent state has changed.');
const configConflict = () => agentError('ABORTED', 'HOST_AGENT_CONFIG_CHANGED', 'The Agent configuration changed; reload it before saving.');
const inviteRejected = () => agentError('UNAUTHENTICATED', 'HOST_AGENT_INVALID_INVITE', 'The host Agent invitation is not valid.');
const activeRequired = () => agentError('FAILED_PRECONDITION', 'HOST_AGENT_ACTIVE_REQUIRED', 'An active host Agent binding is required.');

function targets(tx: DatabaseConnection) { return tx.repository<Target>(targetCollection); }
function bindings(tx: DatabaseConnection) { return tx.repository<Binding>(bindingCollection); }
function updates(tx: DatabaseConnection) { return tx.repository<Update>(updateCollection); }

function targetFor(tx: DatabaseConnection, serverId: string) {
  return targets(tx).findOne({ filter: { serverId } });
}

async function bindingFor(tx: DatabaseConnection, id: string | null | undefined) {
  return id ? await bindings(tx).findOne({ filter: { id }, select: (select) => select.fields(...bindingFields) }) : undefined;
}

async function updateFor(tx: DatabaseConnection, id: string | null | undefined) {
  return id ? await updates(tx).findOne({ filter: { id } }) : undefined;
}

async function audit(tx: DatabaseConnection, serverId: string, actor: LifecycleActor, kind: Audit['kind'], action: AuditAction,
  details: Partial<Pick<Audit, 'recordId' | 'waveId' | 'from' | 'to' | 'version' | 'intervalSeconds' | 'revision'>> = {}) {
  await tx.repository<Audit>(auditCollection).createOne({ values: {
    serverId, kind, action, actorId: actor.id, at: new Date().toISOString(),
    recordId: null, waveId: null, from: null, to: null, version: null, intervalSeconds: null, revision: null, ...details,
  } });
}

export default class HostAgents {
  private readonly runtime: LifecycleRuntime;

  constructor(private readonly db: DatabaseManager) {
    this.runtime = new LifecycleRuntime({ store: createRepositoryLifecycleStore(db) });
    // These processes have no timed transitions or external effects. The device, not a job, reports progression.
    this.runtime.register(bindingLifecycle);
    this.runtime.register(updateLifecycle);
  }

  definitions() {
    return this.runtime.names().map((name) => lifecycleDescriptionView(this.runtime, name));
  }

  // Channel changes serialize with assignments and activation. Ordinary heartbeats do
  // not advance the administrative mutation counter.
  private async claim(tx: DatabaseConnection, target: Target) {
    const { updatedCount } = await targets(tx).updateMany({ filter: { serverId: target.serverId, mutationVersion: target.mutationVersion },
      values: { mutationVersion: target.mutationVersion + 1 } });
    if (updatedCount !== 1) throw stateConflict();
    return target;
  }

  private async managementTarget(tx: DatabaseConnection, serverId: string) {
    const current = await targetFor(tx, serverId);
    if (current) return this.claim(tx, current);
    try {
      const { heartbeatSeconds } = await readAgentDefaults(tx);
      return (await targets(tx).createOne({ values: { serverId, bindingId: null, updateId: null,
        revision: heartbeatSeconds === null ? 0 : 1, intervalSeconds: null, manualUpdate: null, mutationVersion: 0 } })).record;
    } catch (error) {
      if (isUniqueConstraintViolation(error)) throw stateConflict();
      throw error;
    }
  }

  private async authenticate(tx: DatabaseConnection, credential: string) {
    const credentialDigest = digest(credential);
    const binding = await bindings(tx).findOne({
      filter: { credentialDigest, status: 'active' }, select: (select) => select.fields(...bindingFields),
    });
    if (!binding) throw invalidCredential();
    const target = await targetFor(tx, binding.serverId);
    if (!target || target.bindingId !== binding.id) throw invalidCredential();
    return { binding, target, credentialDigest };
  }

  withDevice<T>(credential: string, run: (tx: DatabaseConnection, device: { serverId: string; bindingId: string; os: Binding['os'] }) => Promise<T>, options: { write?: boolean } = {}) {
    return this.db.transaction(async (tx) => {
      const { binding, target } = await this.authenticate(tx, credential);
      if (options.write !== false) await this.claim(tx, target);
      return run(tx, { serverId: target.serverId, bindingId: binding.id, os: binding.os });
    });
  }

  async summaries(serverIds: readonly string[]): Promise<Record<string, Summary>> {
    if (!serverIds.length) return {};
    // Caller supplies only authorized server ids. This projection never selects a digest.
    const db = this.db.connection();
    const rows = await db.query.selectFrom(`${targetCollection} as target`)
      .innerJoin(`${bindingCollection} as binding`, 'target.bindingId', 'binding.id')
      .where('target.serverId', 'in', serverIds)
      .select(summaryFields)
      .execute<Pick<Binding, 'serverId' | 'status' | 'version' | 'lastSeen' | 'effectiveIntervalSeconds' | 'previewUpdates'>>();
    const now = Date.now();
    const byId = new Map(rows.map((row) => [row.serverId, row]));
    return Object.fromEntries(serverIds.map((id) => [id, summarize(byId.get(id), now)]));
  }

  async fleetCandidates(tx: DatabaseConnection, ids: readonly string[]) {
    if (!ids.length) return [];
    const rows = await tx.query.selectFrom(`${targetCollection} as target`)
      .innerJoin(`${bindingCollection} as binding`, 'target.bindingId', 'binding.id')
      .leftJoin(`${updateCollection} as plan`, 'target.updateId', 'plan.id')
      .where('target.serverId', 'in', ids).where('binding.status', '=', 'active')
      .select(['target.serverId', 'target.bindingId', 'target.manualUpdate', 'target.updateId', 'plan.waveId', 'binding.previewUpdates'])
      .execute<{ serverId: string; bindingId: string; manualUpdate: boolean | null; updateId: string | null; waveId: string | null; previewUpdates: boolean }>();
    return rows.map((row) => ({ serverId: row.serverId, bindingId: row.bindingId, previewUpdates: row.previewUpdates,
      manualUpdate: row.manualUpdate ?? (row.updateId !== null && row.waveId === null) }));
  }

  async state(serverId: string, tx = this.db.connection()) {
    const target = await targetFor(tx, serverId);
    const [binding, update, defaults] = await Promise.all([
      target?.bindingId ? bindings(tx).findOne({ filter: { id: target.bindingId }, select: (select) => select.fields(...bindingDetailFields) }) : undefined,
      updateFor(tx, target?.updateId),
      readAgentDefaults(tx),
    ]);
    const now = Date.now();
    const summary = summarize(binding, now);
    // No device message is stored or reflected. An Agent may include paths, credentials or other host data in it.
    const unconfirmed = update?.status === 'succeeded' && (binding?.id !== update.bindingId ||
      binding?.version !== update.version || !binding.lastSeen || Date.parse(binding.lastSeen) < Date.parse(update.statusChangedAt));
    const overdue = update?.status === 'updating' && now - Date.parse(update.statusChangedAt) >= 15 * 60_000;
    const status = unconfirmed || overdue ? 'unknown' : update?.status;
    return {
      serverId, ...summary, os: binding?.os ?? null, arch: binding?.arch ?? null, build: binding?.build ?? null,
      ...(binding?.status === 'active' && binding.os !== null && { monitoringSupported: true as const }),
      inviteExpiresAt: binding?.status === 'invited' && Date.parse(binding.inviteExpiresAt) > now ? binding.inviteExpiresAt : null,
      inventoryProfileReportedAt: binding?.status === 'active' ? binding.inventoryProfileReportedAt : null,
      resourceSnapshot: binding?.status === 'active' && binding.resourceReportedAt && binding.resourceExpiresAt ? {
        cpuPercent: binding.resourceCpuPercent, memoryPercent: binding.resourceMemoryPercent, rootDiskPercent: binding.resourceRootDiskPercent,
        reportedAt: binding.resourceReportedAt, stale: now >= Date.parse(binding.resourceExpiresAt),
      } : null,
      manualUpdate: target?.manualUpdate ?? Boolean(update && update.waveId === null),
      config: { revision: target?.revision ?? 0, intervalSeconds: target?.intervalSeconds ?? null, defaultIntervalSeconds: defaults.heartbeatSeconds,
        appliedRevision: binding?.appliedRevision ?? null, effectiveIntervalSeconds: binding?.effectiveIntervalSeconds ?? null },
      update: update && status ? { id: update.id, waveId: update.waveId, version: update.version, status, enabled: update.enabled, updatedAt: update.statusChangedAt, message: null } : null,
    };
  }

  async invite(tx: DatabaseConnection, serverId: string, actor: LifecycleActor) {
    const target = await this.managementTarget(tx, serverId);
    const previous = await bindingFor(tx, target.bindingId);
    if (previous?.status === 'active') throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_ALREADY_BOUND', 'This server already has a host Agent binding.');
    if (previous?.status === 'invited') {
      await this.runtime.fire(bindingLifecycle.name, previous.id, 'replaceInvite', { actor, transaction: tx });
      await bindings(tx).updateOne({ filter: { id: previous.id }, values: { inviteDigest: null } });
      await audit(tx, serverId, actor, 'binding', 'replaceInvite', { recordId: previous.id, from: 'invited', to: 'replaced' });
    }
    const token = secret('tai');
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + inviteLifetimeMs).toISOString();
    await this.runtime.create(bindingLifecycle.name, { id, serverId, inviteDigest: digest(token), inviteExpiresAt: expiresAt }, { actor, transaction: tx });
    await targets(tx).updateOne({ filter: { serverId }, values: { bindingId: id } });
    await audit(tx, serverId, actor, 'binding', 'invite', { recordId: id, to: 'invited' });
    return { token, expiresAt };
  }

  async enroll(token: string) {
    const inviteDigest = digest(token);
    return this.db.transaction(async (tx) => {
      const invitation = await bindings(tx).findOne({ filter: { inviteDigest, status: 'invited' }, select: (select) => select.fields(...bindingFields) });
      if (!invitation || Date.parse(invitation.inviteExpiresAt) <= Date.now()) throw inviteRejected();
      const target = await targetFor(tx, invitation.serverId);
      if (target?.bindingId !== invitation.id) throw inviteRejected();
      try { await this.claim(tx, target); }
      catch (error) { if (error instanceof Error && 'reason' in error && error.reason === 'HOST_AGENT_STATE_CHANGED') throw inviteRejected(); throw error; }
      if (Date.parse(invitation.inviteExpiresAt) <= Date.now()) throw inviteRejected();
      const credential = secret('tad');
      const actor = { id: `device:${invitation.id}`, system: true };
      await this.runtime.fire(bindingLifecycle.name, invitation.id, 'enroll', { actor, transaction: tx });
      await bindings(tx).updateOne({ filter: { id: invitation.id }, values: { inviteDigest: null, activeServerId: target.serverId, credentialDigest: digest(credential) } });
      await audit(tx, target.serverId, actor, 'binding', 'enroll', { recordId: invitation.id, from: 'invited', to: 'active' });
      return { credential };
    });
  }

  async revoke(tx: DatabaseConnection, serverId: string, actor: LifecycleActor) {
    const target = await targetFor(tx, serverId);
    if (!target) return;
    await this.claim(tx, target);
    const binding = await bindingFor(tx, target.bindingId);
    if (binding?.status !== 'active' && binding?.status !== 'invited') return;
    await this.runtime.fire(bindingLifecycle.name, binding.id, 'revoke', { actor, transaction: tx });
    await bindings(tx).updateOne({ filter: { id: binding.id }, values: {
      activeServerId: null, inviteDigest: null, credentialDigest: null,
      resourceCpuPercent: null, resourceMemoryPercent: null, resourceRootDiskPercent: null, resourceReportedAt: null, resourceExpiresAt: null,
      previewUpdates: false,
      inventoryProfileReportedAt: null,
    } });
    const update = await updateFor(tx, target.updateId);
    if (update?.enabled) await this.pause(tx, update, actor);
    await audit(tx, serverId, actor, 'binding', 'revoke', { recordId: binding.id, from: binding.status, to: 'revoked' });
  }

  async configure(tx: DatabaseConnection, serverId: string, actor: LifecycleActor, intervalSeconds: number | null, expected: number) {
    const target = await this.managementTarget(tx, serverId);
    if (target.revision !== expected) throw configConflict();
    if (target.intervalSeconds === intervalSeconds) return;
    if (target.revision === maxConfigRevision) throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_CONFIG_LIMIT', 'No further revisions can be created.');
    const revision = target.revision + 1;
    await targets(tx).updateOne({ filter: { serverId }, values: { revision, intervalSeconds } });
    await audit(tx, serverId, actor, 'config', 'configure', { revision, intervalSeconds });
  }

  async configureDefaults(tx: DatabaseConnection, input: z.infer<typeof agentDefaultsInput>) {
    const { previousHeartbeat, values } = await saveAgentDefaults(tx, input);
    if (previousHeartbeat !== values.heartbeatSeconds) {
      // 仅继承默认值的目标修订发生变化；使用目标版本互斥，防止与单机配置写入互相覆盖。
      const rows = await tx.query.selectFrom(targetCollection).where('intervalSeconds', 'is', null)
        .select(['serverId', 'revision', 'mutationVersion']).orderBy('serverId').execute<Pick<Target, 'serverId' | 'revision' | 'mutationVersion'>>();
      for (const { serverId, revision, mutationVersion } of rows) {
        if (revision >= maxConfigRevision) throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_CONFIG_LIMIT', 'No further revisions can be created.');
        const result = await tx.query.updateTable(targetCollection).set({ revision: revision + 1, mutationVersion: mutationVersion + 1 })
          .where('serverId', '=', serverId).where('mutationVersion', '=', mutationVersion).where('intervalSeconds', 'is', null).execute();
        if (result.updatedCount !== 1) throw stateConflict();
      }
    }
    return values;
  }

  private async pause(tx: DatabaseConnection, update: Update, actor: LifecycleActor, waveId = update.waveId) {
    if (update.status === 'waiting') await this.runtime.fire(updateLifecycle.name, update.id, 'pause', { actor, transaction: tx });
    await updates(tx).updateOne({ filter: { id: update.id }, values: { enabled: false } });
    await audit(tx, update.serverId, actor, 'update', 'pause', { recordId: update.id, waveId, from: update.status, to: update.status === 'waiting' ? 'paused' : update.status, version: update.version });
  }

  async assign(tx: DatabaseConnection, serverId: string, actor: LifecycleActor, version: string | null, waveId: string | null = null, expectedBinding?: string) {
    const target = await this.managementTarget(tx, serverId);
    const current = await updateFor(tx, target.updateId);
    if (expectedBinding && (target.bindingId !== expectedBinding || (target.manualUpdate ?? Boolean(current && current.waveId === null)))) throw stateConflict();
    if (version === null) {
      if (current?.enabled) await this.pause(tx, current, actor, waveId ?? current.waveId);
      return;
    }
    const binding = await bindingFor(tx, target.bindingId);
    if (binding?.status !== 'active') throw activeRequired();
    if (agentUpdateChannel(version) !== (binding.previewUpdates === true ? 'preview' : 'stable')) {
      throw binding.previewUpdates === true
        ? agentError('FAILED_PRECONDITION', 'HOST_AGENT_STABLE_UPDATES_REQUIRED', 'Stable updates require a standard host Agent.')
        : agentError('FAILED_PRECONDITION', 'HOST_AGENT_PREVIEW_UPDATES_REQUIRED', 'Prerelease updates require a test host Agent that advertised preview updates.');
    }
    if (waveId === null && target.manualUpdate !== true) {
      await targets(tx).updateOne({ filter: { serverId }, values: { manualUpdate: true } });
    }
    if (current?.enabled && current.bindingId === binding.id && current.version === version) return;
    if (current?.enabled) await this.pause(tx, current, actor, waveId ?? current.waveId);
    const id = randomUUID();
    await this.runtime.create(updateLifecycle.name, { id, serverId, bindingId: binding.id, version, waveId, enabled: true }, { actor, transaction: tx });
    await targets(tx).updateOne({ filter: { serverId }, values: { updateId: id } });
    await audit(tx, serverId, actor, 'update', 'assign', { recordId: id, waveId, to: 'waiting', version });
  }

  async followFleet(tx: DatabaseConnection, serverId: string, actor: LifecycleActor) {
    const target = await this.managementTarget(tx, serverId);
    const current = await updateFor(tx, target.updateId);
    if (!(target.manualUpdate ?? Boolean(current && current.waveId === null))) return;
    if (current?.enabled) await this.pause(tx, current, actor);
    await targets(tx).updateOne({ filter: { serverId }, values: { manualUpdate: false } });
    await audit(tx, serverId, actor, 'update', 'follow');
  }

  async assignWave(tx: DatabaseConnection, serverIds: string[], actor: LifecycleActor, version: string | null, members?: ReadonlyMap<string, string>) {
    const waveId = randomUUID();
    await tx.repository('infraHostAgentWaves').createOne({ values: { id: waveId, serverIds, version, actorId: actor.id, createdAt: new Date().toISOString() } });
    for (const id of serverIds) await this.assign(tx, id, actor, version, waveId, members?.get(id));
    return { waveId, serverIds };
  }

  private async offer(tx: DatabaseConnection, target: Target, bindingId: string, previewUpdates: boolean) {
    const update = await updateFor(tx, target.updateId);
    return update?.enabled && update.bindingId === bindingId && (update.status === 'waiting' || update.status === 'updating') &&
      agentUpdateChannel(update.version) === (previewUpdates === true ? 'preview' : 'stable')
      ? { id: update.id, version: update.version } : null;
  }

  async policy(credential: string) {
    const tx = this.db.connection();
    const { binding, target } = await this.authenticate(tx, credential);
    return { update: await this.offer(tx, target, binding.id, binding.previewUpdates) };
  }

  async heartbeat(credential: string, heartbeat: Heartbeat) {
    const receivedAt = Date.now();
    const lastSeen = new Date(receivedAt).toISOString();
    return this.db.transaction(async (tx) => {
      const { binding, target, credentialDigest } = await this.authenticate(tx, credential);
      const configuredInterval = target.intervalSeconds ?? (await readAgentDefaults(tx)).heartbeatSeconds;
      if (heartbeat.appliedRevision > target.revision || (heartbeat.appliedRevision === target.revision &&
        configuredInterval !== null && heartbeat.intervalSeconds !== configuredInterval)) {
        throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_INVALID_ACK', 'The reported configuration revision or interval is not valid for this device.');
      }
      const { version, os, arch, build, appliedRevision, intervalSeconds, resourceSnapshot, inventoryProfile } = heartbeat;
      const previewUpdates = heartbeat.previewUpdates === true;
      // 与监控写入按同一顺序锁定目标，资料心跳不能把逐卷合计退回系统盘值。
      if (inventoryProfile || previewUpdates !== binding.previewUpdates) await this.claim(tx, target);
      // 旧修订的心跳可以确认，但不能覆盖已接受的状态。未上报指标的心跳不延长样本有效期。
      const { updatedCount } = await tx.query.updateTable(bindingCollection).set({
        lastSeen, version, os, arch, build, appliedRevision, effectiveIntervalSeconds: intervalSeconds, previewUpdates,
        ...(resourceSnapshot && {
          resourceCpuPercent: resourceSnapshot.cpuPercent,
          resourceMemoryPercent: resourceSnapshot.memoryPercent,
          resourceRootDiskPercent: resourceSnapshot.rootDiskPercent,
          resourceReportedAt: lastSeen,
          resourceExpiresAt: new Date(receivedAt + 3_000 * intervalSeconds).toISOString(),
        }),
        ...(inventoryProfile && { inventoryProfileReportedAt: lastSeen }),
      })
        .where('id', '=', binding.id).where('credentialDigest', '=', credentialDigest).where('status', '=', 'active')
        .where('previewUpdates', '=', binding.previewUpdates)
        .where((eb) => eb.or([eb('lastSeen', 'is', null), eb('lastSeen', '<=', lastSeen)]))
        .where((eb) => eb.or([eb('appliedRevision', 'is', null), eb('appliedRevision', '<=', appliedRevision)]))
        .execute();
      let acceptedPreviewUpdates = previewUpdates;
      if (!updatedCount) {
        const current = await bindings(tx).findOne({ filter: { id: binding.id, credentialDigest, status: 'active' }, select: (select) => select.fields('previewUpdates') });
        if (!current) throw invalidCredential();
        acceptedPreviewUpdates = current.previewUpdates;
      }
      if (updatedCount && inventoryProfile) await applyAgentInventory(tx, target.serverId, inventoryProfile, lastSeen);
      if (updatedCount) await recordMonitoringHeartbeat(tx, {
        serverId: target.serverId, bindingId: binding.id, receivedAt,
        previousLastSeen: binding.lastSeen, previousIntervalSeconds: binding.effectiveIntervalSeconds,
      });
      return {
        revision: target.revision, intervalSeconds: configuredInterval,
        update: previewUpdates === acceptedPreviewUpdates ? await this.offer(tx, target, binding.id, previewUpdates) : null,
        acceptsResourceSnapshot: true,
        acceptsInventoryProfile: true,
        acceptsPreviewUpdates: true,
        acceptsMonitoringSeconds: true as const,
        monitoring: await monitoringPolicyFor(tx, target.serverId, heartbeat.monitoringSeconds === true, binding.id),
      };
    });
  }

  async reportMonitoring(credential: string, batch: MonitoringBatch) {
    const now = Date.now();
    await this.db.transaction(async (tx) => {
      const { binding, target } = await this.authenticate(tx, credential);
      if (!binding.os) throw invalidCredential();
      await this.claim(tx, target);
      await storeMonitoring(tx, binding, batch, now);
    });
  }

  async monitoring(serverId: string, window: MonitoringWindow, now: number, telemetry?: string) {
    return this.db.transaction(async (tx) => {
      const target = await targetFor(tx, serverId);
      const binding = await bindingFor(tx, target?.bindingId);
      return readMonitoring(tx, serverId, binding, window, now, telemetry);
    });
  }

  async configureMonitoring(tx: DatabaseConnection, serverId: string, input: Omit<MonitoringInput, 'processNames' | 'probeUrls'> &
    Partial<Pick<MonitoringInput, 'processNames' | 'probeUrls'>>) {
    const target = await targetFor(tx, serverId);
    const binding = await bindingFor(tx, target?.bindingId);
    if (!target || binding?.status !== 'active' || !binding.os) {
      throw agentError('FAILED_PRECONDITION', 'HOST_AGENT_MONITORING_UNAVAILABLE', 'Monitoring requires an active host Agent with a received heartbeat.');
    }
    await this.claim(tx, target);
    const { processNames, probeUrls } = await monitoringPolicyFor(tx, serverId);
    return setMonitoringPolicy(tx, serverId, { ...input, processNames: input.processNames ?? processNames, probeUrls: input.probeUrls ?? probeUrls });
  }

  async result(credential: string, report: ResultReport) {
    return this.db.transaction(async (tx) => {
      const { binding, target } = await this.authenticate(tx, credential);
      const filter = { id: report.id, bindingId: binding.id, serverId: target.serverId, version: report.version };
      let update = await updates(tx).findOne({ filter });
      if (!update) throw agentError('NOT_FOUND', 'HOST_AGENT_UPDATE_NOT_FOUND', 'The host Agent update was not found.');
      // 暂停先于切换授权时，确认迟到的下载失败，但不改写暂停状态或让旧回执阻塞后续更新。
      if (update.status === 'paused' && report.status === 'failed') return;
      const actor = { id: `device:${binding.id}`, system: true };
      // An earlier stage can be replayed after a later one lands, but may never overwrite it.
      const requestId = `device:${report.status}`;
      if (await tx.repository('lifecycleTransitions').exists({ filter: { lifecycle: updateLifecycle.name, recordId: update.id, requestId } })) return;
      await this.claim(tx, target);
      update = await updates(tx).findOne({ filter });
      if (!update) throw stateConflict();
      const transition = updateLifecycle.transitions.get(report.status);
      if (!transition?.from.includes(update.status) || (update.status === 'waiting' && (!update.enabled || target.updateId !== update.id))) {
        throw agentError('ABORTED', 'HOST_AGENT_RESULT_CONFLICT', 'The update result does not follow the current attempt state.');
      }
      // Activation is authorized by the updating result. Recheck the channel for a waiting
      // attempt but let an authorized switch report its outcome after a capability change.
      if (update.status === 'waiting' && report.status === 'updating') {
        const previewUpdates = agentUpdateChannel(update.version) === 'preview';
        if (!(await bindings(tx).exists({ filter: { id: binding.id, previewUpdates } }))) {
          throw agentError('ABORTED', 'HOST_AGENT_RESULT_CONFLICT', 'The update target no longer matches the device update channel.');
        }
      }
      await this.runtime.fire(updateLifecycle.name, update.id, report.status, { actor, requestId, transaction: tx, expect: { version: update.lifecycleVersion } });
      await audit(tx, target.serverId, actor, 'update', report.status, { recordId: update.id, waveId: update.waveId, from: update.status, to: report.status, version: report.version });
    });
  }

  async history(page: number, pageSize: number, serverId?: string) {
    const repo = this.db.repository<Audit>(auditCollection);
    const filter = serverId === undefined ? undefined : { serverId };
    const [rows, total] = await Promise.all([repo.findMany({ filter,
      sort: (sort) => sort.field('id').desc(), offset: (page - 1) * pageSize, limit: pageSize,
    }), repo.count({ filter })]);
    return { data: rows.map((row) => ({ ...row, id: String(row.id) })), meta: { page, pageSize, total } };
  }
}
