import { randomUUID } from 'node:crypto';
import type { DatabaseConnection } from '@nocobase/db';
import { requiresCheckProtocol2, type AgentCheckResult, type CheckTarget, type ResultView } from '../routes/agent-checks-schemas.js';
import { assignments, changedCheck, checks, missingCheck, results, type Assignment, type Check } from './agent-checks.js';
import { storeCheckBucket } from './agent-checks-history.js';
import { equivalentLegacyTargets } from './agent-checks-legacy.js';
import { readAgentDefaults } from './host-agent-defaults.js';
import { recordIndependentCheckAlert } from './host-agent-monitor-alerts.js';
import { monitoringPolicyFor } from './host-agent-monitoring.js';
import { agentError, digest } from './host-agent-state.js';

export type StoredResult = Omit<ResultView, 'receivedAt'> & { receivedAt: number | string; bindingId: string; assignmentId: string; fastChecks: boolean | number };
const historyLimit = 200;
export const resultFields = ['id', 'assignmentId', 'bindingId', 'revision', 'receivedAt', 'status', 'outcome', 'durationMs', 'httpStatus', 'fastChecks'] as const;

export function resultView(row: StoredResult): ResultView {
  const { id, revision, receivedAt, status, outcome, durationMs, httpStatus } = row;
  return { id, revision, receivedAt: new Date(Number(receivedAt)).toISOString(), status, outcome, durationMs, httpStatus };
}

function checkStatus(target: CheckTarget, result: AgentCheckResult): ResultView['status'] {
  const { outcome, httpStatus } = result;
  if (target.kind === 'process' && httpStatus === undefined) {
    if (outcome === 'present') return 'up';
    if (outcome === 'absent') return 'down';
    if (outcome === 'incomplete') return 'unknown';
  } else if (target.kind !== 'process') {
    if (httpStatus === undefined) {
      if (outcome === 'blocked') return 'unknown';
      if (outcome === 'unreachable') return 'down';
      if (outcome === 'reachable' && target.kind === 'tcp') return 'up';
    } else if (target.kind === 'http' && outcome === 'reachable') {
      return httpStatus >= target.statusMin && httpStatus <= target.statusMax ? 'up' : 'down';
    }
  }
  throw agentError('INVALID_ARGUMENT', 'AGENT_CHECK_RESULT_INVALID', 'The result does not match the assigned check type.');
}

export async function reportCheck(tx: DatabaseConnection, device: { serverId: string; bindingId: string }, input: AgentCheckResult, fastChecks: boolean) {
  const assignment = await tx.query.selectFrom(assignments).selectAll().where('serverId', '=', device.serverId)
    .where('id', '=', input.assignmentId).executeTakeFirst<Assignment>();
  if (!assignment) throw missingCheck();
  const { id: assignmentId, checkId, revision, latestId } = assignment;
  const definition = await tx.repository<Check>(checks).findOne({ filter: { id: checkId } });
  if (!definition?.enabled || revision !== definition.revision || revision !== input.revision) throw changedCheck();
  if (!fastChecks && requiresCheckProtocol2(definition.target)) throw changedCheck();
  const checksum = digest(JSON.stringify([input.revision, input.outcome, input.durationMs, input.httpStatus ?? null]));
  const existing = await tx.query.selectFrom(results).select('digest').where('assignmentId', '=', assignmentId).where('bindingId', '=', device.bindingId)
    .where('observationId', '=', input.observationId).value<string>('digest');
  if (existing !== undefined) {
    if (existing !== checksum) throw agentError('ALREADY_EXISTS', 'AGENT_CHECK_OBSERVATION_CONFLICT', 'The observation ID was already used with a different result.');
    return;
  }
  const status = checkStatus(definition.target, input);
  const now = Date.now();
  const interval = fastChecks ? definition.intervalSeconds : Math.max(30, definition.intervalSeconds);
  if (latestId) {
    const last = await tx.query.selectFrom(results).select(['receivedAt', 'bindingId', 'revision']).where('id', '=', latestId)
      .executeTakeFirst<Pick<StoredResult, 'receivedAt' | 'bindingId' | 'revision'>>();
    if (last?.bindingId === device.bindingId && last.revision === revision &&
        now - Number(last.receivedAt) < (interval - 5) * 1000) {
      throw agentError('RESOURCE_EXHAUSTED', 'AGENT_CHECK_RESULT_TOO_SOON', 'The check has already reported in the current interval.');
    }
  }
  const id = randomUUID();
  // 配置修改更新同一分派修订，旧版本的结果不能成为新版本的当前状态。
  const claim = await tx.query.updateTable(assignments).set({ latestId: id }).where('id', '=', assignmentId)
    .where('revision', '=', revision).where('latestId', latestId === null ? 'is' : '=', latestId).execute();
  if (claim.updatedCount !== 1) throw changedCheck();
  await tx.query.insertInto(results).values({
    id, assignmentId, bindingId: device.bindingId, observationId: input.observationId, digest: checksum, revision,
    receivedAt: now, status, outcome: input.outcome, durationMs: input.durationMs, httpStatus: input.httpStatus ?? null, fastChecks,
  }).execute();
  const oldest = await tx.query.selectFrom(results).select('id').where('assignmentId', '=', assignmentId)
    .where('id', '!=', id).orderBy('receivedAt', 'desc').orderBy('id', 'desc').offset(historyLimit - 1).limit(1).pluck<string>('id');
  if (oldest.length) await tx.query.deleteFrom(results).where('assignmentId', '=', assignmentId).where('id', 'in', oldest).execute();
  await storeCheckBucket(tx, { assignmentId, bindingId: device.bindingId, revision }, now, status, input.durationMs);
  // During verification, the equivalent legacy target still owns the alert state and delivery.
  const policy = await monitoringPolicyFor(tx, device.serverId);
  if (equivalentLegacyTargets(policy, definition).length === 0) {
    await recordIndependentCheckAlert(tx, { ...device, assignmentId, revision, status, receivedAt: now,
      maxGapMs: (interval * 2 + definition.timeoutSeconds) * 1000, notify: policy.notify && Boolean(assignment.notify) });
  }
}

export async function checkHistory(tx: DatabaseConnection, checkId: string, serverId: string, page: number, pageSize: number) {
  const id = await tx.query.selectFrom(assignments).select('id').where('checkId', '=', checkId).where('serverId', '=', serverId).value<string>('id');
  if (!id) throw missingCheck();
  const { checkRetention } = await readAgentDefaults(tx);
  const query = tx.query.selectFrom(results).where('assignmentId', '=', id)
    .where('receivedAt', '>=', Date.now() - checkRetention[0].maxAgeSeconds * 1000);
  const [data, counted] = await Promise.all([
    query.select(resultFields).orderBy('receivedAt', 'desc').orderBy('id', 'desc').offset((page - 1) * pageSize).limit(pageSize).execute<StoredResult>(),
    query.select(({ fn }) => [fn.countAll().as('total')]).executeTakeFirst<{ total: number | string }>(),
  ]);
  return { data: data.map(resultView), meta: { page, pageSize, total: Number(counted?.total ?? 0) } };
}
