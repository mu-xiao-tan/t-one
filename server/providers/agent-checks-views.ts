import type { DatabaseConnection } from '@nocobase/db';
import type { CheckView } from '../routes/agent-checks-schemas.js';
import type { CheckAccess } from './agent-checks-access.js';
import { assignments, checks, missingCheck, results, type Assignment, type Check } from './agent-checks.js';
import { canRetireLegacy, equivalentLegacyTargets } from './agent-checks-legacy.js';
import { resultFields, resultView, type StoredResult } from './agent-checks-results.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import { monitoringPolicyFor } from './host-agent-monitoring.js';
import { summarize, targetCollection, type Binding } from './host-agent-state.js';

type Recipient = CheckView['recipients'][number];
type CurrentBinding = Pick<Binding, 'serverId' | 'status' | 'version' | 'lastSeen' | 'effectiveIntervalSeconds' | 'os'> & { bindingId: string };

async function views(tx: DatabaseConnection, definitions: readonly Check[], scope: CheckAccess,
  visibleServers?: readonly { id: string; name: string | null }[]): Promise<CheckView[]> {
  if (!definitions.length) return [];
  const rows = await tx.query.selectFrom(assignments).selectAll().where('checkId', 'in', definitions.map(({ id }) => id))
    .orderBy('serverId').execute<Assignment>();
  const names = new Map((visibleServers ?? await scope.visible(tx, [...new Set(rows.map(({ serverId }) => serverId))]))
    .map(({ id, name }) => [id, name]));
  const visible = rows.filter(({ serverId }) => names.has(serverId));
  const serverIds = [...new Set(visible.map(({ serverId }) => serverId))];
  if (!serverIds.length) return [];
  const resultIds = visible.flatMap(({ latestId }) => latestId ? [latestId] : []);
  const [bindings, observations, configurable] = await Promise.all([
    tx.query.selectFrom(`${targetCollection} as t`).innerJoin(`${bindingCollection} as b`, 't.bindingId', 'b.id')
      .select(['t.serverId', 't.bindingId', 'b.status', 'b.os', 'b.version', 'b.lastSeen', 'b.effectiveIntervalSeconds'])
      .where('t.serverId', 'in', serverIds).execute<CurrentBinding>(),
    resultIds.length ? tx.query.selectFrom(results).select(resultFields).where('id', 'in', resultIds).execute<StoredResult>() : [],
    scope.configurableIds(tx, serverIds),
  ]);
  const includeRetirement = visibleServers === undefined;
  const policies = includeRetirement ? new Map(await Promise.all(serverIds.filter((id) => configurable.has(id)).map(async (id) =>
    [id, await monitoringPolicyFor(tx, id)] as const))) : undefined;
  const byServer = new Map(bindings.map((row) => [row.serverId, row]));
  const byResult = new Map(observations.map((row) => [row.id, row]));
  const byCheck = new Map<string, Assignment[]>();
  for (const row of rows) {
    const assigned = byCheck.get(row.checkId);
    if (assigned) assigned.push(row);
    else byCheck.set(row.checkId, [row]);
  }
  const now = Date.now();
  return definitions.flatMap(({ id, label, target, intervalSeconds, timeoutSeconds, enabled, revision }) => {
    const assigned = byCheck.get(id) ?? [];
    const recipients: Recipient[] = [];
    for (const { serverId, latestId, notify, retiredLegacyAt } of assigned) {
      if (!names.has(serverId)) continue;
      const binding = byServer.get(serverId);
      const sample = latestId ? byResult.get(latestId) : undefined;
      const latest = sample?.bindingId === binding?.bindingId && sample?.revision === revision ? sample : undefined;
      const state = summarize(binding, now).state;
      const effectiveInterval = latest && !latest.fastChecks ? Math.max(30, intervalSeconds) : intervalSeconds;
      const status = !enabled ? 'paused' : state !== 'online' && state !== 'pending' ? 'offline'
        : !latest || now - Number(latest.receivedAt) >= (effectiveInterval * 2 + timeoutSeconds) * 1000 ? 'unreported' : latest.status;
      const policy = policies?.get(serverId);
      const legacy = policy && state === 'online' && canRetireLegacy({ enabled, intervalSeconds, timeoutSeconds }, latest, now)
        ? equivalentLegacyTargets(policy, { target, timeoutSeconds })[0] : undefined;
      recipients.push({ id: serverId, name: names.get(serverId) ?? null, os: binding?.status === 'active' ? binding.os : null,
        status, latest: latest ? resultView(latest) : null, canConfigure: configurable.has(serverId), notify: Boolean(notify),
        retirement: policy && legacy ? { legacyKey: legacy.key, policyRevision: policy.revision } : null,
        retiredLegacyAt: retiredLegacyAt == null ? null : new Date(Number(retiredLegacyAt)).toISOString(),
      });
    }
    if (!recipients.length) return [];
    const first = recipients[0].status;
    const complete = recipients.length === assigned.length;
    const uniform = recipients.every(({ status }) => status === first);
    // 局部可见的异常不能被误读为所有 Agent 均异常。
    const status = uniform && (complete || first !== 'down') ? first : 'partial';
    return [{ id, label, target, intervalSeconds, timeoutSeconds, enabled, revision, recipients,
      status,
      canManage: complete && recipients.every((server) => configurable.has(server.id)),
    }];
  });
}

export async function checkView(tx: DatabaseConnection, definition: Check, scope: CheckAccess): Promise<CheckView> {
  const [row] = await views(tx, [definition], scope);
  if (!row) throw missingCheck();
  return row;
}

export async function listChecks(tx: DatabaseConnection, scope: CheckAccess, page: number, pageSize: number) {
  const candidateIds = await tx.query.selectFrom(assignments).select('serverId').distinct().pluck<string>('serverId');
  const visible = await scope.visible(tx, candidateIds);
  if (!visible.length) return { data: [], meta: { page, pageSize, total: 0 } };
  const base = tx.query.selectFrom(`${checks} as c`).innerJoin(`${assignments} as a`, 'c.id', 'a.checkId')
    .where('a.serverId', 'in', visible.map(({ id }) => id));
  const [ids, counted] = await Promise.all([
    base.select('c.id').distinct().orderBy('c.id').offset((page - 1) * pageSize).limit(pageSize).execute<{ id: string }>(),
    base.select(({ fn }) => [fn.count('c.id').distinct().as('total')]).executeTakeFirst<{ total: number | string }>(),
  ]);
  if (!ids.length) return { data: [], meta: { page, pageSize, total: Number(counted?.total ?? 0) } };
  const definitions = await tx.repository<Check>(checks).findMany({
    filter: (f) => f.or(ids.map(({ id }) => f.string('id').eq(id))), sort: (sort) => sort.field('id').asc(),
  });
  return { data: await views(tx, definitions, scope, visible), meta: { page, pageSize, total: Number(counted?.total ?? 0) } };
}
