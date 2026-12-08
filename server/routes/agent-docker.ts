import { authenticationToken } from '@nocobase/app-plugin-authentication';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError, apiErrorHandler, apiErrorResponses, apiValidator, dataResponse, defineApiRoutes, describeRoute,
  executeIdempotentMutation, listResponse, repositoryIdempotencyToken,
} from '@nocobase/app-server/router';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { inventory } from '../../shared/inventory.js';
import { resolveMonitoringWindow } from '../../shared/monitoring-window.js';
import { dockerTrendQuery, dockerTrendResponse, readDockerHistory } from '../providers/agent-docker-history.js';
import { agentDockerResource, agentDockerToken } from '../providers/agent-docker.js';
import { HostAgentAccess, hostAgentsToken } from '../providers/host-agent-permissions.js';
import InventoryService from '../providers/inventory.js';
import { denied } from '../providers/inventory-validation.js';
import {
  confirmInput, confirmUpdatesInput, confirmUpdatesResponse, dockerJob, dockerJobDetail, dockerResultInput, dockerSyncInput, dockerSyncResponse,
  dockerTargetParams, dockerView, policyInput,
} from './agent-docker-schemas.js';
import { historyMeta, historyQuery, operationHeader, serverParams } from './host-agent-schemas.js';
import { hostAgentAuthentication, hostAgentDevice, type HostAgentRouteEnv } from './host-agents.js';

const tags = ['AgentDocker'];
const success = z.object({ ok: z.literal(true) });
const executionParams = z.object({ id: z.uuid() });
const scopedExecution = serverParams.extend(executionParams.shape);
const noStore = createMiddleware<HostAgentRouteEnv>(async (c, next) => { c.header('Cache-Control', 'no-store'); await next(); });

export default defineApiRoutes((app: Application) => {
  const service = app.container.resolve(agentDockerToken);
  const devices = app.container.resolve(hostAgentsToken);
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const db = app.container.resolve(databaseManagerToken);
  const protection = app.container.resolve(repositoryIdempotencyToken);
  const access = new HostAgentAccess(new InventoryService(db, authz));
  const router = new Hono<HostAgentRouteEnv>();
  const browser = [noStore, auth.required(), authz.middleware()] as const;
  const rootOnly = createMiddleware<HostAgentRouteEnv>(async (c, next) => {
    if (c.var.authz.identity.keyScope || !(await c.var.authz.snapshot()).unrestricted) throw denied();
    await next();
  });
  const limitDockerBody = (maxSize: number) => bodyLimit({ maxSize, onError: (c) => apiErrorHandler(
    new ApiError({ status: 'INVALID_ARGUMENT', httpStatus: 413, reason: 'BODY_TOO_LARGE', domain: 'agentDocker', message: `The Docker request exceeds ${maxSize} bytes.` }), c,
  ) });
  const browserBody = limitDockerBody(4096);

  async function authorizeView(c: Context<HostAgentRouteEnv>, tx: DatabaseConnection, serverId: string) {
    await access.requireRow(tx, c.var.authz, await access.view(c.var.authz), serverId);
  }

  async function canUpdate(c: Context<HostAgentRouteEnv>, tx: DatabaseConnection, serverId: string) {
    const keys = c.var.authz.identity.keyScope?.objects(agentDockerResource);
    if (keys !== undefined && keys !== 'all' && !keys.includes(serverId)) return false;
    const decision = await c.var.authz.authorize({ resource: { type: 'composite', id: agentDockerResource }, action: 'update' });
    if (decision.effect === 'deny') return false;
    const policy = decision.conditions?.database?.[inventory.servers.collection];
    if (!(policy?.read === true || (policy?.read && policy.read.fields && policy.read.fields.includes('id')))) return false;
    return (await access.visibleIds(tx, policy, [serverId])).length === 1;
  }

  async function mutate<I, O>(c: Context<HostAgentRouteEnv>, key: string, serverId: string, actionPath: string, input: I,
    perform: (tx: DatabaseConnection, actor: { id: string }) => Promise<O>) {
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const connection = db.connection();
    async function authorize(tx: DatabaseConnection) {
      await authorizeView(c, tx, serverId);
      if (!await canUpdate(c, tx, serverId)) throw denied();
    }
    const result = await executeIdempotentMutation({
      connection, principal, key, operation: `agentDocker/${serverId}/${actionPath}`, input,
      authorize: () => authorize(connection), authorizeReplay: () => authorize(connection),
      execute: async (tx) => {
        await authorize(tx);
        return perform(tx, { id: c.var.authz.identity.principal.id });
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return result.data;
  }

  router.post('/hostAgents/v1/dockerSync', ...hostAgentAuthentication, limitDockerBody(24_576), describeRoute({
    tags, operationId: 'syncAgentDocker', summary: 'Report Docker inventory and obtain at most one authorized update',
    description: 'Bearer device credential only. An empty request negotiates support for candidateImage and imageCheck without changing state.', security: [],
    responses: { '200': dataResponse(dockerSyncResponse), ...apiErrorResponses },
  }), apiValidator('json', dockerSyncInput), async (c) => {
    const { snapshot } = c.req.valid('json');
    return c.json({ data: await devices.withDevice(c.var.hostAgentCredential, (tx, device) => service.sync(tx, device, snapshot), { write: snapshot !== undefined }) });
  });
  router.post('/hostAgents/v1/dockerResult', ...hostAgentDevice, describeRoute({
    tags, operationId: 'reportAgentDockerResult', summary: 'Report a Docker job outcome from its bound device', security: [],
    responses: { '200': dataResponse(success), ...apiErrorResponses },
  }), apiValidator('json', dockerResultInput), async (c) => {
    const input = c.req.valid('json');
    await devices.withDevice(c.var.hostAgentCredential, (tx, device) => service.report(tx, device, input));
    return c.json({ data: { ok: true as const } });
  });
  router.get('/agentDocker/:serverId', ...browser, describeRoute({
    tags, operationId: 'listAgentDockerContainers', summary: 'Read the latest Docker inventory for a visible server',
    responses: { '200': dataResponse(dockerView), ...apiErrorResponses },
  }), apiValidator('param', serverParams), async (c) => {
    const { serverId } = c.req.valid('param');
    const tx = db.connection();
    await authorizeView(c, tx, serverId);
    return c.json({ data: { ...await service.read(serverId), canUpdate: await canUpdate(c, tx, serverId) } });
  });
  router.get('/agentDocker/:serverId/trend', ...browser, describeRoute({
    tags, operationId: 'readAgentDockerTrend', summary: 'Read Docker project state history for a visible server',
    responses: { '200': dataResponse(dockerTrendResponse), ...apiErrorResponses },
  }), apiValidator('param', serverParams), apiValidator('query', dockerTrendQuery), async (c) => {
    const { serverId } = c.req.valid('param');
    const query = c.req.valid('query');
    const tx = db.connection();
    await authorizeView(c, tx, serverId);
    const now = Date.now();
    return c.json({ data: await readDockerHistory(tx, serverId, query.project, resolveMonitoringWindow(query, now), now) });
  });
  router.put('/agentDocker/:serverId/:target/autoUpdate', ...browser, browserBody, describeRoute({
    tags, operationId: 'setAgentDockerPolicy', summary: 'Set or remove an automatic-update window for a locally managed target',
    responses: { '200': dataResponse(success), ...apiErrorResponses },
  }), apiValidator('param', dockerTargetParams), apiValidator('header', operationHeader), apiValidator('json', policyInput), async (c) => {
    const { serverId, target } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json({ data: await mutate(c, c.req.valid('header')['idempotency-key'], serverId, `${target}/autoUpdate`, input, async (tx, actor) => {
      await service.policy(tx, serverId, target, input.window, actor);
      return { ok: true as const };
    }) });
  });
  router.post('/agentDocker/:serverId/:target/confirmUpdate', ...browser, browserBody, describeRoute({
    tags, operationId: 'confirmAgentDockerUpdate', summary: 'Confirm one exact detected image digest for a locally managed target',
    responses: { '200': dataResponse(z.object({ id: z.uuid() })), ...apiErrorResponses },
  }), apiValidator('param', dockerTargetParams), apiValidator('header', operationHeader), apiValidator('json', confirmInput), async (c) => {
    const { serverId, target } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json({ data: await mutate(c, c.req.valid('header')['idempotency-key'], serverId, `${target}/confirmUpdate`, input, async (tx, actor) =>
      ({ id: await service.confirm(tx, serverId, target, input, actor) })) });
  });
  router.post('/agentDocker/:serverId/confirmUpdates', ...browser, limitDockerBody(8192), describeRoute({
    tags, operationId: 'confirmAgentDockerUpdates', summary: 'Atomically confirm exact detected image digests on one server',
    description: 'All targets must still match the latest eligible candidates. IDs are returned in request order and refer to queued or already-active jobs, not completed updates.',
    responses: { '200': dataResponse(confirmUpdatesResponse), ...apiErrorResponses },
  }), apiValidator('param', serverParams), apiValidator('header', operationHeader), apiValidator('json', confirmUpdatesInput), async (c) => {
    const { serverId } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json({ data: await mutate(c, c.req.valid('header')['idempotency-key'], serverId, 'confirmUpdates', input, async (tx, actor) =>
      ({ ids: await service.confirmUpdates(tx, serverId, input, actor) })) });
  });
  router.get('/agentDocker/:serverId/executions', ...browser, describeRoute({
    tags, operationId: 'listScopedAgentDockerExecutions', summary: 'List Docker updates for a visible server',
    responses: { '200': listResponse(dockerJob, historyMeta), ...apiErrorResponses },
  }), apiValidator('param', serverParams), apiValidator('query', historyQuery), async (c) => {
    const { serverId } = c.req.valid('param');
    const { page, pageSize } = c.req.valid('query');
    await authorizeView(c, db.connection(), serverId);
    return c.json(await service.history(page, pageSize, serverId));
  });
  router.get('/agentDocker/:serverId/executions/:id', ...browser, describeRoute({
    tags, operationId: 'readScopedAgentDockerExecution', summary: 'Read Docker update transition history for a visible server',
    responses: { '200': dataResponse(dockerJobDetail), ...apiErrorResponses },
  }), apiValidator('param', scopedExecution), async (c) => {
    const { serverId, id } = c.req.valid('param');
    await authorizeView(c, db.connection(), serverId);
    return c.json({ data: await service.execution(id, serverId) });
  });
  router.get('/agentDockerWorkflows/executions', ...browser, rootOnly, describeRoute({
    tags, operationId: 'listAgentDockerExecutions', summary: 'List all Docker workflow executions for administrators',
    responses: { '200': listResponse(dockerJob, historyMeta), ...apiErrorResponses },
  }), apiValidator('query', historyQuery), async (c) => {
    const { page, pageSize } = c.req.valid('query');
    return c.json(await service.history(page, pageSize));
  });
  router.get('/agentDockerWorkflows/executions/:id', ...browser, rootOnly, describeRoute({
    tags, operationId: 'readAgentDockerExecution', summary: 'Read Docker update transition history for administrators',
    responses: { '200': dataResponse(dockerJobDetail), ...apiErrorResponses },
  }), apiValidator('param', executionParams), async (c) => c.json({ data: await service.execution(c.req.valid('param').id) }));
  return new Hono().route('/', router);
});
