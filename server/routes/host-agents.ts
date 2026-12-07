import { setTimeout as delay } from 'node:timers/promises';
import { authenticationToken, type AuthEnv } from '@nocobase/app-plugin-authentication';
import { authorizationToken, type AuthorizationEnv } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError, apiErrorHandler, apiErrorResponse, apiErrorResponses, apiValidator, dataResponse, defineApiRoutes,
  describeRoute, executeIdempotentMutation, listResponse, repositoryIdempotencyToken,
} from '@nocobase/app-server/router';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { resolveMonitoringWindow } from '../../shared/monitoring-window.js';
import { agentDefaultsInput, agentDefaultsResponse, readAgentDefaults } from '../providers/host-agent-defaults.js';
import { agentDockerToken } from '../providers/agent-docker.js';
import { HostAgentAccess, hostAgentsToken, type HostAgentAction } from '../providers/host-agent-permissions.js';
import { agentError, credentialPattern, invalidCredential } from '../providers/host-agent-state.js';
import InventoryService from '../providers/inventory.js';
import { denied, missing } from '../providers/inventory-validation.js';
import { monitoringBatch, monitoringInput, monitoringPolicy, monitoringQuery, monitoringResponse } from './host-agent-monitoring-schemas.js';
import {
  assignInput, configureInput, definitionResponse, detailResponse, emptyInput, heartbeatInput, heartbeatResponse,
  fleetWaveInput, fleetWavePreview, fleetWaveQuery,
  historyMeta, historyQuery, historyResponse, inviteInput, operationHeader, policyResponse, resultInput,
  serverParams, summaryQuery, summaryResponse, waveInput, waveResponse,
} from './host-agent-schemas.js';

const scopedMonitoringInput = monitoringInput.omit({ processNames: true, probeUrls: true });

export type HostAgentRouteEnv = AuthEnv & AuthorizationEnv & { Variables: { hostAgentCredential: string } };
type RouteEnv = HostAgentRouteEnv;
const ok = z.object({ ok: z.literal(true) });
const tags = ['HostAgents'];
const recordErrors = { ...apiErrorResponses, '404': apiErrorResponse(404) };
const mutationErrors = { ...recordErrors, '400': apiErrorResponse(400), '409': apiErrorResponse(409), '413': apiErrorResponse(413) };
const deviceErrors = { '401': apiErrorResponse(401), '413': apiErrorResponse(413), '500': apiErrorResponse(500), '503': apiErrorResponse(503) };
const noStore = createMiddleware<RouteEnv>(async (c, next) => {
  c.header('Cache-Control', 'no-store');
  await next();
});
const smallBody = bodyLimit({ maxSize: 4_096, onError: (c) => apiErrorHandler(
  new ApiError({ status: 'INVALID_ARGUMENT', httpStatus: 413, reason: 'BODY_TOO_LARGE', domain: 'hostAgents', message: 'The host Agent body exceeds 4096 bytes.' }), c,
) });
const monitoringReportBody = bodyLimit({ maxSize: 524_288, onError: (c) => apiErrorHandler(
  new ApiError({ status: 'INVALID_ARGUMENT', httpStatus: 413, reason: 'BODY_TOO_LARGE', domain: 'hostAgents', message: 'The monitoring report exceeds 524288 bytes.' }), c,
) });
const agentReportBody = bodyLimit({ maxSize: 16_384, onError: (c) => apiErrorHandler(
  new ApiError({ status: 'INVALID_ARGUMENT', httpStatus: 413, reason: 'BODY_TOO_LARGE', domain: 'hostAgents', message: 'The host Agent payload exceeds 16384 bytes.' }), c,
) });
const deviceTimeout = createMiddleware<RouteEnv>(async (_c, next) => {
  const timer = new AbortController();
  const deadline = delay(10_000, undefined, { signal: timer.signal }).then(() => {
    throw agentError('UNAVAILABLE', 'HOST_AGENT_REQUEST_TIMEOUT', 'The host Agent request timed out.');
  });
  try {
    await Promise.race([next(), deadline]);
  } finally {
    timer.abort();
  }
});
const bearer = createMiddleware<RouteEnv>(async (c, next) => {
  const header = c.req.header('Authorization');
  if (!header?.startsWith('Bearer ') || !credentialPattern.test(header.slice(7))) throw invalidCredential();
  c.set('hostAgentCredential', header.slice(7));
  await next();
});

export const hostAgentAuthentication = [noStore, deviceTimeout, bearer] as const;
export const hostAgentDevice = [...hostAgentAuthentication, agentReportBody] as const;

export default defineApiRoutes((app: Application) => {
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const db = app.container.resolve(databaseManagerToken);
  const service = app.container.resolve(hostAgentsToken);
  const protection = app.container.resolve(repositoryIdempotencyToken);
  const access = new HostAgentAccess(new InventoryService(db, authz));
  const router = new Hono<RouteEnv>();
  const browser = [noStore, auth.required(), authz.middleware()] as const;
  const device = [noStore, deviceTimeout, bearer, smallBody] as const;

  router.post('/hostAgents/v1/enroll', noStore, deviceTimeout, smallBody, describeRoute({
    tags, operationId: 'enrollHostAgent', summary: 'Enroll a Linux host Agent', description: 'Authenticates using a one-time invitation. No session is accepted as a device credential.',
    security: [], responses: { '200': dataResponse(z.object({ credential: z.string() })), ...deviceErrors },
  }), apiValidator('json', inviteInput), async (c) => c.json({ data: await service.enroll(c.req.valid('json').token) }));
  router.post('/hostAgents/v1/heartbeat', ...hostAgentDevice, describeRoute({
    tags, operationId: 'acceptHostAgentHeartbeat', summary: 'Accept the latest host Agent heartbeat',
    description: 'Requires the host Agent Bearer credential. Test Agents may advertise preview updates after the server returns acceptsPreviewUpdates. Omitting previewUpdates on an accepted heartbeat clears the capability.',
    security: [], responses: { '200': dataResponse(heartbeatResponse), '400': apiErrorResponse(400), '409': apiErrorResponse(409), ...deviceErrors },
  }), apiValidator('json', heartbeatInput), async (c) => c.json({ data: await service.heartbeat(c.var.hostAgentCredential, c.req.valid('json')) }));
  router.post('/hostAgents/v1/policy', ...device, describeRoute({
    tags, operationId: 'getHostAgentPolicy', summary: 'Get the selected host Agent update',
    description: 'Requires the host Agent Bearer credential. Offers only a version matching the binding’s update channel. No request body; does not count as a heartbeat.',
    security: [], responses: { '200': dataResponse(policyResponse), ...deviceErrors },
  }), async (c) => c.json({ data: await service.policy(c.var.hostAgentCredential) }));
  router.post('/hostAgents/v1/updateResult', ...device, describeRoute({
    tags, operationId: 'reportHostAgentUpdateResult', summary: 'Report a host Agent update result', description: 'Requires the host Agent Bearer credential. Repeating an accepted stage or reporting a pre-switch failure for a paused update is acknowledged without changing its state.',
    security: [], responses: { '200': dataResponse(ok), '404': apiErrorResponse(404), '409': apiErrorResponse(409), ...deviceErrors },
  }), apiValidator('json', resultInput), async (c) => {
    await service.result(c.var.hostAgentCredential, c.req.valid('json'));
    return c.json({ data: { ok: true } });
  });
  router.post('/hostAgents/v1/monitoring', noStore, deviceTimeout, bearer, monitoringReportBody, describeRoute({
    tags, operationId: 'reportHostAgentMonitoring', summary: 'Persist a bound host Agent monitoring batch',
    description: 'Requires a device Bearer credential. Exact batch replays are acknowledged after commit without writing or refreshing heartbeat.',
    security: [], responses: { '200': dataResponse(ok), '400': apiErrorResponse(400), '409': apiErrorResponse(409), ...deviceErrors },
  }), apiValidator('json', monitoringBatch), async (c) => {
    await service.reportMonitoring(c.var.hostAgentCredential, c.req.valid('json'));
    return c.json({ data: { ok: true } });
  });

  function requireAccess(action?: HostAgentAction) {
    return createMiddleware<RouteEnv>(async (c, next) => {
      const view = await access.view(c.var.authz);
      const policy = action ? await access.requireAction(c.var.authz, action) : undefined;
      const parsed = serverParams.safeParse(c.req.param());
      if (parsed.success) await access.requireRow(db.connection(), c.var.authz, view, parsed.data.serverId, policy);
      await next();
    });
  }

  async function state(c: Context<RouteEnv>, serverId: string) {
    const connection = db.connection();
    const [details, capabilities] = await Promise.all([service.state(serverId, connection), access.capabilities(connection, c.var.authz, serverId)]);
    return { data: { ...details, capabilities } };
  }

  async function authorizeMutation(c: Context<RouteEnv>, tx: DatabaseConnection, action: HostAgentAction, serverId: string) {
    const [view, policy] = await Promise.all([access.view(c.var.authz), access.requireAction(c.var.authz, action)]);
    await access.requireRow(tx, c.var.authz, view, serverId, policy);
  }

  async function mutate<T>(c: Context<RouteEnv>, serverId: string, action: HostAgentAction, key: string, input: T,
    write: (tx: DatabaseConnection, actor: { id: string }) => Promise<void>) {
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const connection = db.connection();
    const actor = { id: c.var.authz.identity.principal.id };
    const result = await executeIdempotentMutation({
      connection, key, principal, operation: `hostAgents/${serverId}/${action}`, input,
      authorize: () => authorizeMutation(c, connection, action, serverId),
      authorizeReplay: () => authorizeMutation(c, connection, action, serverId),
      execute: async (tx) => {
        await authorizeMutation(c, tx, action, serverId);
        await write(tx, actor);
        return { ok: true };
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return state(c, serverId);
  }

  router.get('/hostAgents', ...browser, requireAccess(), describeRoute({
    tags, operationId: 'getHostAgentSummaries', summary: 'Get host Agent status for visible servers', description: 'Requires the Servers page and scoped server View. Unavailable IDs are omitted.',
    responses: { '200': dataResponse(z.record(z.string(), summaryResponse.extend({ canUpdate: z.boolean() }))), ...apiErrorResponses },
  }), apiValidator('query', summaryQuery), async (c) => {
    const connection = db.connection();
    const view = await access.view(c.var.authz);
    const ids = await access.visibleIds(connection, view, [...new Set(c.req.valid('query').serverIds.split(','))]);
    const [statuses, updateIds] = await Promise.all([service.summaries(ids), access.updateIds(connection, c.var.authz, ids)]);
    return c.json({ data: Object.fromEntries(Object.entries(statuses).map(([id, summary]) => [id, {
      ...summary, canUpdate: updateIds.has(id) && ['online', 'offline', 'pending'].includes(summary.state),
    }])) });
  });
  router.post('/hostAgents/updateWaves', ...browser, requireAccess('update'), smallBody, describeRoute({
    tags, operationId: 'createHostAgentUpdateWave', summary: 'Assign or pause an update for up to 50 selected servers',
    description: 'Every server requires current scoped View and Update and must match the assigned version’s release channel. A failed target rolls back the entire wave.',
    responses: { '200': dataResponse(waveResponse), ...mutationErrors },
  }), apiValidator('header', operationHeader), apiValidator('json', waveInput), async (c) => {
    const { serverIds: requested, version } = c.req.valid('json');
    const serverIds = [...new Set(requested)].sort();
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const view = await access.view(c.var.authz);
    const connection = db.connection();
    const authorize = async (tx: DatabaseConnection) => {
      if ((await access.visibleIds(tx, view, serverIds)).length !== serverIds.length) throw missing();
      if ((await access.updateIds(tx, c.var.authz, serverIds)).size !== serverIds.length) throw denied();
    };
    const result = await executeIdempotentMutation({
      connection, key: c.req.valid('header')['idempotency-key'], principal, operation: 'hostAgents/updateWaves', input: { serverIds, version },
      authorize: () => authorize(connection), authorizeReplay: () => authorize(connection),
      execute: async (tx) => {
        await authorize(tx);
        return service.assignWave(tx, serverIds, { id: c.var.authz.identity.principal.id }, version);
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return c.json({ data: result.data });
  });
  router.get('/hostAgents/fleetWave', ...browser, requireAccess('update'), describeRoute({
    tags, operationId: 'previewHostAgentFleetWave', summary: 'List visible bound hosts and eligibility for a release channel',
    responses: { '200': dataResponse(fleetWavePreview), ...recordErrors },
  }), apiValidator('query', fleetWaveQuery), async (c) => {
    const { channel } = c.req.valid('query');
    const view = await access.view(c.var.authz);
    return c.json({ data: await db.transaction(async (tx) => {
      const visible = await access.boundServers(tx, view);
      const names = new Map(visible.map(({ id, name }) => [id, name]));
      const rows: z.infer<typeof fleetWavePreview> = [];
      for (let i = 0; i < visible.length; i += 100) {
        const ids = visible.slice(i, i + 100).map(({ id }) => id);
        const permitted = await access.updateIds(tx, c.var.authz, ids);
        for (const row of await service.fleetCandidates(tx, ids)) {
          rows.push({ serverId: row.serverId, name: names.get(row.serverId) ?? null, bindingId: row.bindingId,
            status: !permitted.has(row.serverId) ? 'noPermission' : row.manualUpdate ? 'manual'
              : row.previewUpdates !== (channel === 'preview') ? 'channel' : 'eligible' });
        }
      }
      return rows.sort((a, b) => (a.name ?? a.serverId).localeCompare(b.name ?? b.serverId));
    }) });
  });
  router.post('/hostAgents/fleetWave', ...browser, requireAccess('update'), monitoringReportBody, describeRoute({
    tags, operationId: 'createHostAgentFleetWave', summary: 'Assign a version to the exact set of bindings confirmed in the preview',
    responses: { '200': dataResponse(waveResponse), ...mutationErrors },
  }), apiValidator('header', operationHeader), apiValidator('json', fleetWaveInput), async (c) => {
    const input = c.req.valid('json');
    const version = input.version;
    const members = [...input.members].sort((a, b) => a.serverId.localeCompare(b.serverId));
    const serverIds = members.map(({ serverId }) => serverId);
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const view = await access.view(c.var.authz);
    const connection = db.connection();
    const authorize = async (tx: DatabaseConnection) => {
      for (let i = 0; i < serverIds.length; i += 100) {
        const ids = serverIds.slice(i, i + 100);
        if ((await access.visibleIds(tx, view, ids)).length !== ids.length) throw missing();
        if ((await access.updateIds(tx, c.var.authz, ids)).size !== ids.length) throw denied();
      }
    };
    const result = await executeIdempotentMutation({
      connection, key: c.req.valid('header')['idempotency-key'], principal, operation: 'hostAgents/fleetWave', input: { version, members },
      authorize: () => authorize(connection), authorizeReplay: () => authorize(connection),
      execute: async (tx) => {
        await authorize(tx);
        return service.assignWave(tx, serverIds, { id: c.var.authz.identity.principal.id }, version,
          new Map(members.map(({ serverId, bindingId }) => [serverId, bindingId])));
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return c.json({ data: result.data });
  });
  router.get('/hostAgents/boundServers', ...browser, describeRoute({
    tags, operationId: 'listBoundHostAgentServers', summary: 'List visible servers with an active Agent binding',
    description: 'Requires scoped server View. Includes offline Agents and excludes invitations and revoked bindings.',
    responses: { '200': dataResponse(z.array(z.object({ id: z.string(), name: z.string().nullable(), os: z.string().nullable() }))), ...apiErrorResponses },
  }), async (c) => {
    const view = await access.view(c.var.authz);
    return c.json({ data: await db.transaction((tx) => access.boundServers(tx, view)) });
  });
  const requireRoot = async (c: Context<RouteEnv>) => {
    if (c.var.authz.identity.keyScope || !(await c.var.authz.snapshot()).unrestricted) throw denied();
  };
  const rootOnly = createMiddleware<RouteEnv>(async (c, next) => {
    await requireRoot(c);
    await next();
  });
  router.get('/hostAgents/defaults', ...browser, rootOnly, describeRoute({
    tags, operationId: 'getHostAgentDefaults', summary: 'Read the instance-wide heartbeat and monitoring history defaults',
    responses: { '200': dataResponse(agentDefaultsResponse), ...recordErrors },
  }), async (c) => c.json({ data: await readAgentDefaults(db.connection()) }));
  router.put('/hostAgents/defaults', ...browser, rootOnly, smallBody, describeRoute({
    tags, operationId: 'configureHostAgentDefaults', summary: 'Set the instance-wide heartbeat and monitoring history defaults',
    responses: { '200': dataResponse(agentDefaultsResponse), ...mutationErrors },
  }), apiValidator('header', operationHeader), apiValidator('json', agentDefaultsInput), async (c) => {
    const input = c.req.valid('json');
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const authorize = () => requireRoot(c);
    const result = await executeIdempotentMutation({
      connection: db.connection(), key: c.req.valid('header')['idempotency-key'], principal, operation: 'hostAgents/defaults', input,
      authorize, authorizeReplay: authorize,
      execute: async (tx) => {
        await authorize();
        return service.configureDefaults(tx, input);
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return c.json({ data: result.data });
  });
  router.get('/hostAgents/:serverId', ...browser, requireAccess(), describeRoute({
    tags, operationId: 'getHostAgentState', summary: 'Get a server’s host Agent state', responses: { '200': dataResponse(detailResponse), ...recordErrors },
  }), apiValidator('param', serverParams), async (c) => c.json(await state(c, c.req.valid('param').serverId)));
  router.post('/hostAgents/:serverId/invite', ...browser, requireAccess('bind'), smallBody, describeRoute({
    tags, operationId: 'inviteHostAgent', summary: 'Issue a single-use host Agent invitation',
    description: 'The raw token is never persisted or replayed. A fresh invitation replaces any outstanding invitation for this server.',
    responses: { '200': dataResponse(z.object({ token: z.string(), expiresAt: z.iso.datetime() })), ...mutationErrors },
  }), apiValidator('param', serverParams), apiValidator('json', emptyInput), async (c) => {
    const { serverId } = c.req.valid('param');
    const data = await db.transaction(async (tx) => {
      await authorizeMutation(c, tx, 'bind', serverId);
      return service.invite(tx, serverId, { id: c.var.authz.identity.principal.id });
    });
    return c.json({ data });
  });
  router.post('/hostAgents/:serverId/revoke', ...browser, requireAccess('bind'), smallBody, describeRoute({
    tags, operationId: 'revokeHostAgent', summary: 'Revoke a host Agent or cancel an invitation', responses: { '200': dataResponse(detailResponse), ...mutationErrors },
  }), apiValidator('param', serverParams), apiValidator('header', operationHeader), apiValidator('json', emptyInput), async (c) => {
    const { serverId } = c.req.valid('param');
    return c.json(await mutate(c, serverId, 'bind', c.req.valid('header')['idempotency-key'], c.req.valid('json'), (tx, actor) => service.revoke(tx, serverId, actor)));
  });
  router.put('/hostAgents/:serverId/config', ...browser, requireAccess('configure'), smallBody, describeRoute({
    tags, operationId: 'configureHostAgent', summary: 'Set or clear the host Agent interval override', responses: { '200': dataResponse(detailResponse), ...mutationErrors },
  }), apiValidator('param', serverParams), apiValidator('header', operationHeader), apiValidator('json', configureInput), async (c) => {
    const { serverId } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json(await mutate(c, serverId, 'configure', c.req.valid('header')['idempotency-key'], input,
      (tx, actor) => service.configure(tx, serverId, actor, input.intervalSeconds, input.expectedRevision)));
  });
  router.put('/hostAgents/:serverId/update', ...browser, requireAccess('update'), smallBody, describeRoute({
    tags, operationId: 'assignHostAgentUpdate', summary: 'Assign an update version or pause updates for one server',
    description: 'Stable versions require a standard binding. Release candidates require a binding that advertised preview updates.',
    responses: { '200': dataResponse(detailResponse), ...mutationErrors },
  }), apiValidator('param', serverParams), apiValidator('header', operationHeader), apiValidator('json', assignInput), async (c) => {
    const { serverId } = c.req.valid('param');
    const input = c.req.valid('json');
    return c.json(await mutate(c, serverId, 'update', c.req.valid('header')['idempotency-key'], input,
      (tx, actor) => 'follow' in input ? service.followFleet(tx, serverId, actor) : service.assign(tx, serverId, actor, input.version)));
  });
  router.get('/hostAgents/:serverId/history', ...browser, requireAccess('history'), describeRoute({
    tags, operationId: 'listHostAgentHistory', summary: 'List a permitted server’s host Agent executions and changes', responses: { '200': listResponse(historyResponse, historyMeta), ...recordErrors },
  }), apiValidator('param', serverParams), apiValidator('query', historyQuery), async (c) => {
    const { page, pageSize } = c.req.valid('query');
    return c.json(await service.history(page, pageSize, c.req.valid('param').serverId));
  });
  router.get('/hostAgents/:serverId/monitoring', ...browser, requireAccess(), describeRoute({
    tags, operationId: 'getHostAgentMonitoring', summary: 'Read authorized monitoring for a server',
    responses: { '200': dataResponse(monitoringResponse), ...recordErrors },
  }), apiValidator('param', serverParams), apiValidator('query', monitoringQuery), async (c) => {
    const query = c.req.valid('query');
    const now = Date.now();
    const data = await service.monitoring(c.req.valid('param').serverId, resolveMonitoringWindow(query, now), now, query.telemetry);
    return c.json({ data });
  });
  router.put('/hostAgents/:serverId/monitoring', ...browser, requireAccess('configure'), agentReportBody, describeRoute({
    tags, operationId: 'configureHostAgentMonitoring', summary: 'Set scoped monitoring configuration for a host Agent',
    responses: { '200': dataResponse(monitoringPolicy), ...mutationErrors },
  }), apiValidator('param', serverParams), apiValidator('header', operationHeader), apiValidator('json', scopedMonitoringInput), async (c) => {
    const { serverId } = c.req.valid('param');
    const input = c.req.valid('json');
    const principal = await protection.principal(c);
    if (!principal) throw denied();
    const connection = db.connection();
    const authorize = () => authorizeMutation(c, connection, 'configure', serverId);
    const result = await executeIdempotentMutation({
      connection, principal, key: c.req.valid('header')['idempotency-key'], operation: `hostAgents/${serverId}/monitoring`, input,
      authorize, authorizeReplay: authorize,
      execute: async (tx) => {
        await authorizeMutation(c, tx, 'configure', serverId);
        return service.configureMonitoring(tx, serverId, input);
      },
    });
    c.header('Idempotency-Replayed', String(result.replayed));
    return c.json({ data: result.data });
  });

  router.get('/hostAgentWorkflows/definitions', ...browser, rootOnly, describeRoute({
    tags, operationId: 'listHostAgentWorkflowDefinitions', summary: 'List the host Agent workflow definitions', responses: { '200': dataResponse(z.array(definitionResponse)), ...apiErrorResponses },
  }), (c) => c.json({ data: [...service.definitions(), app.container.resolve(agentDockerToken).definition()] }));
  router.get('/hostAgentWorkflows/executions', ...browser, rootOnly, describeRoute({
    tags, operationId: 'listHostAgentWorkflowExecutions', summary: 'List host Agent workflow executions', responses: { '200': listResponse(historyResponse, historyMeta), ...apiErrorResponses },
  }), apiValidator('query', historyQuery), async (c) => {
    const { page, pageSize } = c.req.valid('query');
    return c.json(await service.history(page, pageSize));
  });

  return new Hono().route('/', router);
});
