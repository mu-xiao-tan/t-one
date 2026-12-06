import { authenticationToken } from '@nocobase/app-plugin-authentication';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError, apiErrorHandler, apiErrorResponse, apiErrorResponses, apiValidator, dataResponse, defineApiRoutes, describeRoute,
  executeIdempotentMutation, listResponse, repositoryIdempotencyToken,
} from '@nocobase/app-server/router';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { monitoringWindowQuery, resolveMonitoringWindow } from '../../shared/monitoring-window.js';
import { agentChecksToken, assignments, changedCheck, missingCheck } from '../providers/agent-checks.js';
import { createCheckAccess } from '../providers/agent-checks-access.js';
import { checkBucketHistory, checkTrendHistory } from '../providers/agent-checks-history.js';
import { legacyTargets, retireLegacyCheck } from '../providers/agent-checks-legacy.js';
import { checkHistory, reportCheck } from '../providers/agent-checks-results.js';
import { checkView, listChecks } from '../providers/agent-checks-views.js';
import { bindingCollection } from '../providers/host-agent-lifecycles.js';
import { hostAgentsToken } from '../providers/host-agent-permissions.js';
import { monitoringPolicyFor } from '../providers/host-agent-monitoring.js';
import { agentError, targetCollection } from '../providers/host-agent-state.js';
import { denied } from '../providers/inventory-validation.js';
import {
  agentCheckAssignment, agentCheckResult, assignmentProtocol, checkAgentParams, checkAssignableServer, checkBucket, checkCreate,
  checkDelete, checkNotification, checkPage, checkPageMeta, checkParams, checkRetirement, checkTrend, checkUpdate, checkView as checkViewSchema, legacyCheck, resultView,
} from './agent-checks-schemas.js';
import { operationHeader, serverParams } from './host-agent-schemas.js';
import { hostAgentDevice, type HostAgentRouteEnv } from './host-agents.js';

const listMeta = z.object({ total: z.number().int() });
const receiptResponse = z.object({ id: z.uuidv4(), revision: z.number().int() });
const tags = ['AgentChecks'];
const recordErrors = { ...apiErrorResponses, '404': apiErrorResponse(404) };
const writeErrors = { ...recordErrors, '400': apiErrorResponse(400), '409': apiErrorResponse(409), '413': apiErrorResponse(413) };
const noStore = createMiddleware<HostAgentRouteEnv>(async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });
const checkBody = bodyLimit({ maxSize: 8192, onError: (c) => apiErrorHandler(new ApiError({
  status: 'INVALID_ARGUMENT', httpStatus: 413, reason: 'BODY_TOO_LARGE', domain: 'hostAgents', message: 'The check request exceeds 8192 bytes.',
}), c) });

export default defineApiRoutes((app: Application) => {
  const container = app.container;
  const auth = container.resolve(authenticationToken);
  const authz = container.resolve(authorizationToken);
  const db = container.resolve(databaseManagerToken);
  const protection = container.resolve(repositoryIdempotencyToken);
  const service = container.resolve(agentChecksToken);
  const hosts = container.resolve(hostAgentsToken);
  const access = createCheckAccess(app);
  const router = new Hono<HostAgentRouteEnv>();
  const browser = [noStore, auth.required(), authz.middleware()] as const;

  router.post('/hostAgents/v1/checkAssignments', ...hostAgentDevice, describeRoute({
    tags, operationId: 'getDeviceCheckAssignments', summary: 'Get enabled checks for the authenticated Agent',
    security: [], responses: { '200': dataResponse(z.object({ checks: z.array(agentCheckAssignment) })), ...recordErrors },
  }), apiValidator('query', assignmentProtocol), async (c) => {
    const { version } = c.req.valid('query');
    const checks = await hosts.withDevice(c.var.hostAgentCredential, (tx, device) => service.deviceAssignments(tx, device.serverId, version === '2'), { write: false });
    return c.json({ data: { checks } });
  });
  router.post('/hostAgents/v1/checkResults', ...hostAgentDevice, describeRoute({
    tags, operationId: 'reportDeviceCheckResult', summary: 'Store an observation for an assigned Agent check',
    security: [], responses: { '200': dataResponse(z.object({ ok: z.literal(true) })), '429': apiErrorResponse(429), ...writeErrors },
  }), apiValidator('query', assignmentProtocol), apiValidator('json', agentCheckResult), async (c) => {
    const { version } = c.req.valid('query');
    await hosts.withDevice(c.var.hostAgentCredential, (tx, device) => reportCheck(tx, device, c.req.valid('json'), version === '2'), { write: true });
    return c.json({ data: { ok: true as const } });
  });

  router.get('/agentChecks/targets', ...browser, describeRoute({
    tags, operationId: 'listAssignableCheckTargets', summary: 'List bound Agents in the caller’s View and Configure scopes',
    responses: { '200': listResponse(checkAssignableServer, listMeta), ...apiErrorResponses },
  }), async (c) => {
    const scope = await access(c.var.authz);
    const data = await db.transaction((tx) => scope.targets(tx));
    return c.json({ data, meta: { total: data.length } });
  });
  router.get('/agentChecks/targets/:serverId/legacy', ...browser, describeRoute({
    tags, operationId: 'listLegacyAgentCheckTargets', summary: 'Read convertible targets from the old policy without changing it',
    responses: { '200': listResponse(legacyCheck, listMeta), ...recordErrors },
  }), apiValidator('param', serverParams), async (c) => {
    const scope = await access(c.var.authz, true);
    const server = c.req.valid('param').serverId;
    const data = await db.transaction(async (tx) => {
      await scope.requireRecipients(tx, [server]);
      return legacyTargets(await monitoringPolicyFor(tx, server)).map(({ label, target }) => ({ label, target }));
    });
    return c.json({ data, meta: { total: data.length } });
  });
  router.get('/agentChecks', ...browser, describeRoute({
    tags, operationId: 'listAgentChecks', summary: 'List check states for the caller’s visible Agents',
    responses: { '200': listResponse(checkViewSchema, checkPageMeta), ...apiErrorResponses },
  }), apiValidator('query', checkPage), async (c) => {
    const scope = await access(c.var.authz);
    const { page, pageSize } = c.req.valid('query');
    return c.json(await db.transaction((tx) => listChecks(tx, scope, page, pageSize)));
  });
  router.get('/agentChecks/:checkId', ...browser, describeRoute({
    tags, operationId: 'getAgentCheck', summary: 'Get a check and its visible Agent states',
    responses: { '200': dataResponse(checkViewSchema), ...recordErrors },
  }), apiValidator('param', checkParams), async (c) => {
    const scope = await access(c.var.authz);
    const { checkId } = c.req.valid('param');
    const data = await db.transaction(async (tx) => checkView(tx, await service.requireDefinition(tx, checkId), scope));
    return c.json({ data });
  });
  router.get('/agentChecks/:checkId/agents/:serverId/history', ...browser, describeRoute({
    tags, operationId: 'listAgentCheckHistory', summary: 'Read recent history for one visible Agent assigned to the check',
    responses: { '200': listResponse(resultView, checkPageMeta), ...recordErrors },
  }), apiValidator('param', checkAgentParams), apiValidator('query', checkPage), async (c) => {
    const scope = await access(c.var.authz);
    const { checkId, serverId } = c.req.valid('param');
    const { page, pageSize } = c.req.valid('query');
    return c.json(await db.transaction(async (tx) => {
      if (!(await scope.visible(tx, [serverId])).length) throw missingCheck();
      return checkHistory(tx, checkId, serverId, page, pageSize);
    }));
  });
  router.get('/agentChecks/:checkId/agents/:serverId/buckets', ...browser, describeRoute({
    tags, operationId: 'listAgentCheckBuckets', summary: 'Read retained time buckets for one visible Agent assigned to the check',
    responses: { '200': listResponse(checkBucket, checkPageMeta), ...recordErrors },
  }), apiValidator('param', checkAgentParams), apiValidator('query', checkPage), async (c) => {
    const scope = await access(c.var.authz);
    const { checkId, serverId } = c.req.valid('param');
    const { page, pageSize } = c.req.valid('query');
    return c.json(await db.transaction(async (tx) => {
      if (!(await scope.visible(tx, [serverId])).length) throw missingCheck();
      return checkBucketHistory(tx, checkId, serverId, page, pageSize);
    }));
  });
  router.get('/agentChecks/:checkId/agents/:serverId/trend', ...browser, describeRoute({
    tags, operationId: 'getAgentCheckTrend', summary: 'Read a bounded trend for one visible Agent assigned to the check',
    description: 'Uses retained buckets overlapping the selected time window. Window bounds and point timestamps are Unix milliseconds.',
    responses: { '200': dataResponse(checkTrend), ...recordErrors },
  }), apiValidator('param', checkAgentParams), apiValidator('query', monitoringWindowQuery), async (c) => {
    const scope = await access(c.var.authz);
    const { checkId, serverId } = c.req.valid('param');
    const now = Date.now();
    const window = resolveMonitoringWindow(c.req.valid('query'), now);
    const data = await db.transaction(async (tx) => {
      if (!(await scope.visible(tx, [serverId])).length) throw missingCheck();
      return checkTrendHistory(tx, checkId, serverId, window, now);
    });
    return c.json({ data });
  });

  async function mutateRecipient(c: Context<HostAgentRouteEnv>, key: string, checkId: string, serverId: string, action: string,
    input: unknown, write: (tx: DatabaseConnection) => Promise<z.infer<typeof receiptResponse>>) {
    const scope = await access(c.var.authz, true);
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const connection = db.connection();
    const authorize = () => scope.requireRecipients(connection, [serverId]);
    const result = await executeIdempotentMutation({
      connection, key, principal, input, operation: `agentChecks/${checkId}/agents/${serverId}/${action}`,
      authorize, authorizeReplay: authorize,
      execute: async (tx) => {
        await scope.requireRecipients(tx, [serverId]);
        return write(tx);
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return result.data;
  }

  router.post('/agentChecks/:checkId/agents/:serverId/retireLegacy', ...browser, checkBody, describeRoute({
    tags, operationId: 'retireLegacyAgentCheck', summary: 'Explicitly retire the verified equivalent legacy target on one Agent',
    responses: { '200': dataResponse(receiptResponse), ...writeErrors },
  }), apiValidator('param', checkAgentParams), apiValidator('header', operationHeader), apiValidator('json', checkRetirement), async (c) => {
    const { checkId, serverId } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json({ data: await mutateRecipient(c, c.req.valid('header')['idempotency-key'], checkId, serverId, 'retireLegacy', input, (tx) =>
      retireLegacyCheck(tx, service, checkId, serverId, c.var.authz.identity.principal.id, input, (policy) => hosts.configureMonitoring(tx, serverId, policy))) });
  });

  router.patch('/agentChecks/:checkId/agents/:serverId/notification', ...browser, checkBody, describeRoute({
    tags, operationId: 'configureAgentCheckNotification', summary: 'Set the existing monitoring notification preference for one assigned Agent',
    responses: { '200': dataResponse(receiptResponse), ...writeErrors },
  }), apiValidator('param', checkAgentParams), apiValidator('header', operationHeader), apiValidator('json', checkNotification), async (c) => {
    const { checkId, serverId } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json({ data: await mutateRecipient(c, c.req.valid('header')['idempotency-key'], checkId, serverId, 'notification', input, async (tx) => {
      const assignment = tx.query.selectFrom(assignments).where('checkId', '=', checkId).where('serverId', '=', serverId);
      if (!await assignment.exists()) throw missingCheck();
      const claim = await tx.query.updateTable(assignments).set({ notify: input.notify }).where('checkId', '=', checkId)
        .where('serverId', '=', serverId).where('revision', '=', input.expectedRevision).execute();
      if (claim.updatedCount !== 1) throw changedCheck();
      return { id: checkId, revision: input.expectedRevision };
    }) });
  });

  async function mutate(c: Context<HostAgentRouteEnv>, key: string, operation: string, input: unknown, checkId: string | undefined,
    requested: readonly string[], execute: (tx: DatabaseConnection, before: readonly string[]) => Promise<z.infer<typeof receiptResponse>>) {
    const scope = await access(c.var.authz, true);
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const connection = db.connection();
    const result = await executeIdempotentMutation<{ record: z.infer<typeof receiptResponse>; affected: string[] }>({
      connection, key, principal, input, operation: `agentChecks/${operation}`,
      authorize: async () => {
        const current = checkId ? await service.recipients(connection, checkId) : [];
        await scope.requireRecipients(connection, [...new Set([...current, ...requested])]);
      },
      authorizeReplay: async (saved) => {
        const current = await service.recipients(connection, saved.record.id);
        await scope.requireRecipients(connection, [...new Set([...saved.affected, ...current])]);
      },
      execute: async (tx) => {
        const before = checkId ? await service.recipients(tx, checkId) : [];
        if (checkId && !before.length && !await service.definition(tx, checkId)) throw missingCheck();
        const affected = [...new Set([...before, ...requested])];
        // 读写都在回执事务内核对；隐藏的原有接收方不能被顺带移除、暂停或删除。
        await scope.requireRecipients(tx, affected);
        const additions = requested.filter((id) => !before.includes(id));
        if (additions.length) {
          const active = await tx.query.selectFrom(`${targetCollection} as t`).innerJoin(`${bindingCollection} as b`, 't.bindingId', 'b.id')
            .where('t.serverId', 'in', additions).where('b.status', '=', 'active').select('t.serverId').execute<{ serverId: string }>();
          if (active.length !== additions.length) throw agentError('FAILED_PRECONDITION', 'AGENT_CHECK_BINDING_REQUIRED', 'New check recipients must have an active Agent binding.');
        }
        return { record: await execute(tx, before), affected };
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return result.data.record;
  }

  router.post('/agentChecks', ...browser, checkBody, describeRoute({
    tags, operationId: 'createAgentCheck', summary: 'Create one check and explicitly assign its Agents',
    responses: { '201': dataResponse(receiptResponse), ...writeErrors },
  }), apiValidator('header', operationHeader), apiValidator('json', checkCreate), async (c) => {
    const input = c.req.valid('json');
    return c.json({ data: await mutate(c, c.req.valid('header')['idempotency-key'], 'create', input, undefined, input.serverIds, (tx) => service.create(tx, input)) }, 201);
  });
  router.patch('/agentChecks/:checkId', ...browser, checkBody, describeRoute({
    tags, operationId: 'updateAgentCheck', summary: 'Edit a check or pause or resume it with an expected revision',
    responses: { '200': dataResponse(receiptResponse), ...writeErrors },
  }), apiValidator('param', checkParams), apiValidator('header', operationHeader), apiValidator('json', checkUpdate), async (c) => {
    const { checkId } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json({ data: await mutate(c, c.req.valid('header')['idempotency-key'], `${checkId}/update`, input, checkId,
      'serverIds' in input ? input.serverIds : [], (tx, before) => service.update(tx, checkId, input, before)) });
  });
  router.delete('/agentChecks/:checkId', ...browser, describeRoute({
    tags, operationId: 'deleteAgentCheck', summary: 'Delete a check and its observations with an expected revision',
    responses: { '204': { description: 'Check deleted' }, ...writeErrors },
  }), apiValidator('param', checkParams), apiValidator('header', operationHeader), apiValidator('query', checkDelete), async (c) => {
    const { checkId } = c.req.valid('param');
    const query = c.req.valid('query');
    await mutate(c, c.req.valid('header')['idempotency-key'], `${checkId}/delete`, query, checkId, [], (tx) => service.remove(tx, checkId, query.expectedRevision));
    return c.body(null, 204);
  });

  return new Hono().route('/', router);
});
