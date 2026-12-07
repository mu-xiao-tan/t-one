import { randomUUID } from 'node:crypto';
import type { Application } from '@nocobase/app-server/application';
import { jobExecutorServiceToken } from '@nocobase/app-server/jobs';
import { databaseManagerToken, isUniqueConstraintViolation, type DatabaseConnection, type RepositoryRecord } from '@nocobase/db';
import type { ScheduleExecutor } from '@nocobase/jobs';
import { createServiceToken, ServiceProvider, type ServiceToken } from '@nocobase/service-provider';
import {
  maxDeviceChecks, requiresCheckProtocol2,
  type AgentCheckAssignment, type CheckCreate, type CheckDefinition, type CheckUpdate,
} from '../routes/agent-checks-schemas.js';
import { compactCheckHistory } from './agent-checks-history.js';
import { removeIndependentCheckAlertStates } from './host-agent-monitor-alerts.js';
import { agentError, maxConfigRevision } from './host-agent-state.js';

export const checks = 'infraAgentChecks';
export const assignments = 'infraAgentCheckAssignments';
export const results = 'infraAgentCheckResults';

export type Check = RepositoryRecord & CheckDefinition & { id: string; revision: number };
export type Assignment = RepositoryRecord & {
  id: string; checkId: string; serverId: string; slot: number; revision: number; latestId: string | null;
  notify: boolean | number; retiredLegacyAt: number | string | null;
};

export const missingCheck = () => agentError('NOT_FOUND', 'AGENT_CHECK_NOT_FOUND', 'The check or assignment was not found.');
export const changedCheck = () => agentError('ABORTED', 'AGENT_CHECK_CHANGED', 'The check changed; reload its current revision before retrying.');
const limitReached = () => agentError('FAILED_PRECONDITION', 'AGENT_CHECK_LIMIT', 'A selected Agent already has the maximum number of checks.');

export class AgentChecks {
  definition(tx: DatabaseConnection, id: string) {
    return tx.repository<Check>(checks).findOne({ filter: { id } });
  }

  recipients(tx: DatabaseConnection, checkId: string) {
    return tx.query.selectFrom(assignments).select('serverId').where('checkId', '=', checkId).pluck<string>('serverId');
  }

  async requireDefinition(tx: DatabaseConnection, id: string) {
    const row = await this.definition(tx, id);
    if (!row) throw missingCheck();
    return row;
  }

  private async addAssignments(tx: DatabaseConnection, checkId: string, revision: number, serverIds: readonly string[]) {
    if (!serverIds.length) return;
    const occupied = await tx.query.selectFrom(assignments).select(['serverId', 'slot'])
      .where('serverId', 'in', serverIds).execute<Pick<Assignment, 'serverId' | 'slot'>>();
    const slots = new Map<string, Set<number>>();
    for (const { serverId, slot } of occupied) {
      const used = slots.get(serverId);
      if (used) used.add(slot);
      else slots.set(serverId, new Set([slot]));
    }
    const rows = [...serverIds].sort().map((serverId) => {
      const used = slots.get(serverId);
      let slot = 0;
      while (slot < maxDeviceChecks && used?.has(slot)) slot++;
      if (slot === maxDeviceChecks) throw limitReached();
      return { id: randomUUID(), checkId, serverId, revision, slot, latestId: null };
    });
    try { await tx.query.insertInto(assignments).values(rows).execute(); }
    catch (error) { if (isUniqueConstraintViolation(error)) throw changedCheck(); throw error; }
  }

  async create(tx: DatabaseConnection, input: CheckCreate) {
    const { serverIds, ...definition } = input;
    const id = randomUUID();
    const revision = 1;
    await tx.repository<Check>(checks).createOne({ values: { id, revision, ...definition } });
    await this.addAssignments(tx, id, revision, serverIds);
    return { id, revision };
  }

  async update(tx: DatabaseConnection, id: string, input: CheckUpdate, previous: readonly string[]) {
    const { expectedRevision, ...patch } = input;
    if (expectedRevision >= maxConfigRevision) throw changedCheck();
    const revision = expectedRevision + 1;
    const { serverIds, ...definition } = 'serverIds' in patch ? patch : { ...patch, serverIds: undefined };
    const { updatedCount } = await tx.repository<Check>(checks).updateMany({ filter: { id, revision: expectedRevision }, values: { ...definition, revision } });
    if (updatedCount !== 1) throw changedCheck();
    const removed = serverIds && previous.filter((serverId) => !serverIds.includes(serverId));
    if (removed?.length) {
      const ids = await tx.query.selectFrom(assignments).select('id').where('checkId', '=', id).where('serverId', 'in', removed).pluck<string>('id');
      await tx.query.deleteFrom(assignments).where('checkId', '=', id).where('serverId', 'in', removed).execute();
      await removeIndependentCheckAlertStates(tx, ids);
    }
    await tx.query.updateTable(assignments).set({ revision }).where('checkId', '=', id).execute();
    if (serverIds) await this.addAssignments(tx, id, revision, serverIds.filter((serverId) => !previous.includes(serverId)));
    return { id, revision };
  }

  async remove(tx: DatabaseConnection, id: string, revision: number) {
    const ids = await tx.query.selectFrom(assignments).select('id').where('checkId', '=', id).pluck<string>('id');
    const { deletedCount } = await tx.query.deleteFrom(checks).where('id', '=', id).where('revision', '=', revision).execute();
    if (deletedCount !== 1) throw changedCheck();
    await removeIndependentCheckAlertStates(tx, ids);
    return { id, revision };
  }

  async deviceAssignments(tx: DatabaseConnection, serverId: string, fastChecks: boolean): Promise<AgentCheckAssignment[]> {
    const rows = await tx.query.selectFrom(`${assignments} as a`).innerJoin(`${checks} as c`, 'a.checkId', 'c.id')
      .where('a.serverId', '=', serverId).where('c.enabled', '=', true).select(['a.id', 'c.id as checkId', 'a.revision']).orderBy('a.slot')
      .execute<{ id: string; checkId: string; revision: number }>();
    if (!rows.length) return [];
    const definitions = await tx.repository<Check>(checks).findMany({
      filter: (f) => f.or(rows.map(({ checkId }) => f.string('id').eq(checkId))),
    });
    const mapped = new Map(definitions.map((row) => [row.id, row]));
    return rows.flatMap(({ id, checkId, revision }) => {
      const row = mapped.get(checkId);
      if (!row?.enabled || row.revision !== revision || !fastChecks && requiresCheckProtocol2(row.target)) return [];
      return [{ id, revision, target: row.target, intervalSeconds: fastChecks ? row.intervalSeconds : Math.max(30, row.intervalSeconds), timeoutSeconds: row.timeoutSeconds }];
    });
  }
}

export const agentChecksToken: ServiceToken<AgentChecks> = createServiceToken('app/agent-checks');

export default class AgentChecksProvider extends ServiceProvider<Application> {
  readonly name = 'app/agent-checks';
  private executor?: ScheduleExecutor;

  override register(): void {
    this.app.container.singleton(agentChecksToken, () => new AgentChecks());
  }

  override async start(): Promise<void> {
    const { container } = this.app;
    const db = container.resolve(databaseManagerToken);
    this.executor = container.resolve(jobExecutorServiceToken).getScheduleExecutor('t-one-agent-checks');
    await this.executor.addJob({
      name: 'compact-check-history', options: { every: 60_000 }, payload: {},
      execute: ({ runAt }) => compactCheckHistory(db, runAt.getTime()),
    });
    await this.executor.setup();
  }

  override async shutdown(): Promise<void> {
    await this.executor?.shutdown();
  }
}
