import type { DatabaseConnection } from '@nocobase/db';
import type { z } from 'zod';
import { checkTarget, type checkRetirement, type CheckTarget } from '../routes/agent-checks-schemas.js';
import type { MonitoringInput, MonitoringPolicy } from '../routes/host-agent-monitoring-schemas.js';
import { assignments, changedCheck, missingCheck, results, type AgentChecks, type Assignment, type Check } from './agent-checks.js';
import { resultFields, type StoredResult } from './agent-checks-results.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import { handoffIndependentCheckAlert } from './host-agent-monitor-alerts.js';
import { monitoringPolicyFor } from './host-agent-monitoring.js';
import { agentError, summarize, targetCollection, type Binding } from './host-agent-state.js';

type LegacyEntry = { label: string; key: string; target: CheckTarget };

export function legacyTargets({ probeUrls, processNames }: Pick<MonitoringPolicy, 'probeUrls' | 'processNames'>): LegacyEntry[] {
  return [
    ...processNames.map((name) => ({ label: name, key: `process:${name}`, candidate: { kind: 'process', name, match: 'commandName' } })),
    ...probeUrls.map((value) => {
      const u = new URL(value);
      const pathStart = value.indexOf('/', 'https://'.length);
      const sourcePath = pathStart < 0 ? '/' : value.slice(pathStart);
      const path = encodeURI(sourcePath.replace(/\p{Surrogate}/gu, '\uFFFD')).replace(/%25([\da-f]{2})/giu, '%$1');
      return { label: value, key: `probe:${value}`, candidate: { kind: 'http', scheme: 'https', host: u.hostname, port: 443, path,
        legacyAuthority: value.slice('https://'.length, pathStart < 0 ? undefined : pathStart), statusMin: 200, statusMax: 299 } };
    }),
  ].flatMap(({ label, candidate, key }) => {
    const target = checkTarget.safeParse(candidate);
    if (!target.success) return [];
    let title = '';
    for (const part of label) {
      if (title.length + part.length > 100) break;
      title += part;
    }
    return [{ label: title, key, target: target.data }];
  });
}

export function equivalentLegacyTargets(policy: MonitoringPolicy, check: Pick<Check, 'target' | 'timeoutSeconds'>) {
  const { target, timeoutSeconds } = check;
  if (target.kind === 'tcp') return [];
  return legacyTargets(policy).filter(({ target: legacy }) => {
    if (legacy.kind === 'process') return target.kind === 'process' && target.match === 'commandName' && target.name === legacy.name && timeoutSeconds >= 3;
    return legacy.kind === 'http' && target.kind === 'http' && timeoutSeconds === 4 &&
      target.scheme === legacy.scheme && target.host === legacy.host && target.port === legacy.port && target.path === legacy.path &&
      target.statusMin === legacy.statusMin && target.statusMax === legacy.statusMax && target.legacyAuthority === legacy.legacyAuthority;
  });
}

export function canRetireLegacy(check: Pick<Check, 'enabled' | 'intervalSeconds' | 'timeoutSeconds'>, observation: StoredResult | undefined, now: number) {
  const interval = observation?.fastChecks ? check.intervalSeconds : Math.max(30, check.intervalSeconds);
  return check.enabled && observation?.status === 'up' && now - Number(observation.receivedAt) <
    (interval * 2 + check.timeoutSeconds) * 1000;
}

export async function retireLegacyCheck(tx: DatabaseConnection, service: AgentChecks, checkId: string, serverId: string, actorId: string,
  input: z.infer<typeof checkRetirement>, savePolicy: (input: MonitoringInput) => Promise<unknown>) {
  const check = await service.requireDefinition(tx, checkId);
  const row = await tx.query.selectFrom(assignments).selectAll().where('checkId', '=', checkId).where('serverId', '=', serverId).executeTakeFirst<Assignment>();
  if (!row) throw missingCheck();
  if (check.revision !== input.expectedRevision || row.revision !== check.revision) throw changedCheck();
  const [policy, binding, latest] = await Promise.all([
    monitoringPolicyFor(tx, serverId),
    tx.query.selectFrom(`${targetCollection} as t`).innerJoin(`${bindingCollection} as b`, 't.bindingId', 'b.id')
      .where('t.serverId', '=', serverId).select(['b.id', 'b.status', 'b.version', 'b.lastSeen', 'b.effectiveIntervalSeconds', 'b.os'])
      .executeTakeFirst<Pick<Binding, 'id' | 'status' | 'version' | 'lastSeen' | 'effectiveIntervalSeconds' | 'os'>>(),
    row.latestId ? tx.query.selectFrom(results).select(resultFields).where('id', '=', row.latestId).executeTakeFirst<StoredResult>() : undefined,
  ]);
  if (policy.revision !== input.expectedPolicyRevision) throw agentError('ABORTED', 'AGENT_CHECK_LEGACY_CHANGED', 'The legacy monitoring policy changed; reload before retrying.');
  const equivalent = equivalentLegacyTargets(policy, check).find(({ key }) => key === input.legacyKey);
  const now = Date.now();
  if (!equivalent || !binding || summarize(binding, now).state !== 'online' || latest?.bindingId !== binding.id || latest.revision !== check.revision ||
      !canRetireLegacy(check, latest, now)) {
    throw agentError('FAILED_PRECONDITION', 'AGENT_CHECK_LEGACY_UNVERIFIED', 'A recent successful result from the active equivalent check is required.');
  }
  const legacyKey = equivalent.key;
  // The host policy writer claims the device target; report ingestion and reassignment use that same serialization point.
  await savePolicy({ expectedRevision: policy.revision, notify: policy.notify, thresholds: policy.thresholds,
    processNames: policy.processNames.filter((name) => `process:${name}` !== legacyKey),
    probeUrls: policy.probeUrls.filter((url) => `probe:${url}` !== legacyKey),
  });
  const claim = await tx.query.updateTable(assignments).set({ notify: policy.notify || Boolean(row.notify), retiredLegacyKey: legacyKey,
    retiredLegacyAt: now, retiredLegacyBy: actorId }).where('id', '=', row.id).where('revision', '=', row.revision)
    .where('latestId', '=', row.latestId).execute();
  if (claim.updatedCount !== 1) throw changedCheck();
  await handoffIndependentCheckAlert(tx, { serverId, bindingId: binding.id, assignmentId: row.id, revision: check.revision, legacyKey, receivedAt: now });
  return { id: checkId, revision: check.revision };
}
