import { randomUUID } from 'node:crypto';
import type { Application } from '@nocobase/app-server/application';
import { isUniqueConstraintViolation, type DatabaseConnection, type RepositoryRecord } from '@nocobase/db';
import { createServiceToken, ServiceProvider, type ServiceToken } from '@nocobase/service-provider';
import {
  checkTarget, maxDeviceChecks,
  type AgentCheckAssignment, type CheckCreate, type CheckDefinition, type CheckUpdate,
} from '../routes/agent-checks-schemas.js';
import { monitoringPolicyFor } from './host-agent-monitoring.js';
import { agentError, maxConfigRevision } from './host-agent-state.js';

export const checks = 'infraAgentChecks';
export const assignments = 'infraAgentCheckAssignments';
export const results = 'infraAgentCheckResults';

export type Check = RepositoryRecord & CheckDefinition & { id: string; revision: number };
export type Assignment = RepositoryRecord & {
  id: string; checkId: string; serverId: string; slot: number; revision: number; latestId: string | null;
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
    if (removed?.length) await tx.query.deleteFrom(assignments).where('checkId', '=', id).where('serverId', 'in', removed).execute();
    await tx.query.updateTable(assignments).set({ revision }).where('checkId', '=', id).execute();
    if (serverIds) await this.addAssignments(tx, id, revision, serverIds.filter((serverId) => !previous.includes(serverId)));
    return { id, revision };
  }

  async remove(tx: DatabaseConnection, id: string, revision: number) {
    const { deletedCount } = await tx.query.deleteFrom(checks).where('id', '=', id).where('revision', '=', revision).execute();
    if (deletedCount !== 1) throw changedCheck();
    return { id, revision };
  }

  async deviceAssignments(tx: DatabaseConnection, serverId: string): Promise<AgentCheckAssignment[]> {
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
      return row?.enabled && row.revision === revision ? [{ id, revision, target: row.target, intervalSeconds: row.intervalSeconds, timeoutSeconds: row.timeoutSeconds }] : [];
    });
  }

  async legacy(tx: DatabaseConnection, serverId: string) {
    const { probeUrls, processNames } = await monitoringPolicyFor(tx, serverId);
    return [
      ...processNames.map((name) => ({ label: name, candidate: { kind: 'process', name } })),
      ...probeUrls.map((value) => {
        const u = new URL(value);
        const pathStart = value.indexOf('/', 'https://'.length);
        const sourcePath = pathStart < 0 ? '/' : value.slice(pathStart);
        const path = encodeURI(sourcePath.replace(/\p{Surrogate}/gu, '\uFFFD')).replace(/%25([\da-f]{2})/giu, '%$1');
        return { label: value, candidate: { kind: 'http', scheme: 'https', host: u.hostname, port: 443, path, statusMin: 200, statusMax: 299 } };
      }),
    ].flatMap(({ label, candidate }) => {
      const target = checkTarget.safeParse(candidate);
      if (!target.success) return [];
      let title = '';
      for (const part of label) {
        if (title.length + part.length > 100) break;
        title += part;
      }
      return [{ label: title, target: target.data }];
    });
  }
}

export const agentChecksToken: ServiceToken<AgentChecks> = createServiceToken('app/agent-checks');

export default class AgentChecksProvider extends ServiceProvider<Application> {
  readonly name = 'app/agent-checks';

  override register(): void {
    this.app.container.singleton(agentChecksToken, () => new AgentChecks());
  }
}
