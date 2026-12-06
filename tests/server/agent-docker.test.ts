import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { expect } from 'vitest';
import { z } from 'zod';
import { dockerAutoDeadline, validDockerWindow } from '../../server/providers/agent-docker-policy.js';
import { dockerJobDetail, dockerSyncResponse, dockerView } from '../../server/routes/agent-docker-schemas.js';
import { createStandaloneServer } from '../../server/standalone.js';

const test = createAppTest({
  createServer: createStandaloneServer, connections: ['main'],
  config: { app: { publicOrigin: 'http://localhost' }, auth: { secret: 'agent-docker-tests-local-only-secret', emailAndPassword: { disableSignUp: false } } },
});
const browser = (input: unknown, method = 'POST', key = `${Date.now()}.${randomUUID()}`) => ({
  method, headers: { origin: 'http://localhost', 'content-type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input),
});
const agent = (input: unknown, credential?: string) => ({
  method: 'POST', headers: { 'content-type': 'application/json', ...(credential ? { Authorization: `Bearer ${credential}` } : {}) }, body: JSON.stringify(input),
});
const data = <T>(shape: z.ZodType<T>) => z.object({ data: shape }).transform((value) => value.data);
const identifier = data(z.object({ id: z.uuid() })).transform((value) => value.id);
const target = 'a'.repeat(64);
const containerId = 'b'.repeat(64);
const sourceId = `sha256:${'c'.repeat(64)}`;
const digest = `sha256:${'d'.repeat(64)}`;
const candidate = { target, containerId, sourceId, digest };
const snapshot = {
  availability: 'available', truncated: false,
  containers: [{ target, containerId, sourceId, name: 'demo-web-1', project: 'demo', service: 'web', status: 'running', health: 'healthy',
    image: 'registry.example.test/demo/web:stable', installedDigest: `sha256:${'e'.repeat(64)}`, remoteDigest: digest, eligibility: 'eligible' }],
};

async function bind(session: TestSession, send: (path: string, request: RequestInit) => Promise<Response>, name: string, os: 'linux' | 'windows' = 'linux') {
  const created = await session.fetch('/inventory/servers', browser({ values: { name } }));
  expect(created.status).toBe(201);
  const serverId = identifier.parse(await created.json());
  const invite = await session.fetch(`/hostAgents/${serverId}/invite`, browser({}));
  const { token } = data(z.object({ token: z.string() })).parse(await invite.json());
  const enrolled = await send('/hostAgents/v1/enroll', agent({ token }));
  const { credential } = data(z.object({ credential: z.string() })).parse(await enrolled.json());
  expect((await send('/hostAgents/v1/heartbeat', agent({ version: '1.0.0', os, arch: 'amd64', build: 'standard', appliedRevision: 0, intervalSeconds: 30 }, credential))).status).toBe(200);
  return { serverId, credential, path: `/agentDocker/${serverId}` };
}

async function requestData<T>(response: Response, schema: z.ZodType<T>) {
  expect(response.status).toBe(200);
  return schema.parse(await response.json());
}

function atOffset(now: Date, minutes: number) {
  return new Date(now.getTime() + minutes * 60_000).toISOString().slice(11, 16);
}

test('requires active device credentials and separate scoped rights; Windows cannot advertise update eligibility', async ({ request, testApp, app }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const host = await bind(root, request, 'Linux Docker ACL');
  const windows = await bind(root, request, 'Windows Docker unsupported', 'windows');
  expect((await request('/hostAgents/v1/dockerSync', agent({ snapshot }))).status).toBe(401);
  expect((await request(host.path)).status).toBe(401);
  expect(await requestData(await request('/hostAgents/v1/dockerSync', agent({ snapshot }, windows.credential)), data(dockerSyncResponse))).toEqual({ job: null });
  expect(await requestData(await root.fetch(windows.path), data(dockerView))).toMatchObject({ availability: 'unsupported', containers: [] });
  expect((await request('/hostAgents/v1/dockerSync', agent({ snapshot: { ...snapshot, containers: [snapshot.containers[0], snapshot.containers[0]] } }, host.credential))).status).toBe(400);
  await requestData(await request('/hostAgents/v1/dockerSync', agent({ snapshot }, host.credential)), data(dockerSyncResponse));

  const userSecret = randomUUID();
  const { permissionSets } = app.container.resolve(authorizationToken);
  await permissionSets.create({ key: 'docker-viewer', grants: [
    { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
    { resource: { type: 'page', id: 'infraBook.hostAgents' }, actions: [{ action: 'access' }] },
    { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [{ action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([host.serverId]) } } }] },
  ] });
  const username = 'docker_viewer';
  expect((await root.fetch('/users', browser({ username, name: 'Docker viewer', email: 'docker-viewer@example.test', password: userSecret,
    roleScopes: { app: ['docker-viewer'] } }))).status).toBe(201);
  const viewer = await signIn(testApp, { username, password: userSecret });
  expect(await requestData(await viewer.fetch(host.path), data(dockerView))).toMatchObject({ canUpdate: false, containers: [{ target }] });
  expect((await viewer.fetch(windows.path)).status).toBe(404);
  expect((await viewer.fetch(`${host.path}/${target}/confirmUpdate`, browser({ containerId, sourceId, digest }))).status).toBe(403);
  expect((await viewer.fetch('/agentDockerWorkflows/executions')).status).toBe(403);
});

test('queues only the exact confirmed candidate; wrong binding and contradictory terminal replays cannot alter history', async ({ request, testApp }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const host = await bind(root, request, 'Manual Docker');
  const other = await bind(root, request, 'Foreign Docker');
  const sync = () => request('/hostAgents/v1/dockerSync', agent({ snapshot }, host.credential)).then((response) => requestData(response, data(dockerSyncResponse)));
  const submit = `${host.path}/${target}/confirmUpdate`;
  const input = { containerId, sourceId, digest };
  expect(await sync()).toEqual({ job: null });
  expect((await root.fetch(submit, browser({ ...input, digest: sourceId }))).status).toBe(409);
  const id = await requestData(await root.fetch(submit, browser(input)), identifier);
  expect(await requestData(await root.fetch(submit, browser(input)), identifier)).toBe(id);
  const first = await sync();
  expect(first.job).toMatchObject({ ...candidate, id });
  expect(await sync()).toEqual(first);
  const execution = `${host.path}/executions/${id}`;
  expect(await requestData(await root.fetch(execution), data(dockerJobDetail))).toMatchObject({ mode: 'manual', status: 'updating' });
  const result = { id, status: 'rolledBack', reason: 'healthFailed' };
  expect((await request('/hostAgents/v1/dockerResult', agent(result, other.credential))).status).toBe(404);
  expect((await request('/hostAgents/v1/dockerResult', agent(result, host.credential))).status).toBe(200);
  expect((await request('/hostAgents/v1/dockerResult', agent(result, host.credential))).status).toBe(200);
  expect((await request('/hostAgents/v1/dockerResult', agent({ id, status: 'succeeded', reason: null }, host.credential))).status).toBe(409);
  const completed = await requestData(await root.fetch(execution), data(dockerJobDetail));
  expect(completed).toMatchObject({ status: 'rolledBack', reason: 'healthFailed' });
  expect(completed.history.map(({ to }) => to)).toEqual(['waiting', 'updating', 'rolledBack']);
  expect(await sync()).toEqual({ job: null });
});

test('automatic update is opt-in, window-bound, and does not repeat after a failed attempt', async ({ request, testApp }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const host = await bind(root, request, 'Automatic Docker');
  const sync = () => request('/hostAgents/v1/dockerSync', agent({ snapshot }, host.credential)).then((response) => requestData(response, data(dockerSyncResponse)));
  expect(await sync()).toEqual({ job: null });
  const path = `${host.path}/${target}/autoUpdate`;
  const now = new Date();
  expect((await root.fetch(path, browser({ window: { start: '00:00', end: '00:00', timeZone: 'UTC' } }, 'PUT'))).status).toBe(400);
  expect((await root.fetch(path, browser({ window: { start: '00:00', end: '04:00', timeZone: 'Mars/Olympus' } }, 'PUT'))).status).toBe(400);
  expect((await root.fetch(path, browser({ window: { start: atOffset(now, 30), end: atOffset(now, 60), timeZone: 'UTC' } }, 'PUT'))).status).toBe(200);
  expect(await sync()).toEqual({ job: null });
  expect((await root.fetch(path, browser({ window: { start: atOffset(now, -10), end: atOffset(now, 15), timeZone: 'UTC' } }, 'PUT'))).status).toBe(200);
  const { job } = await sync();
  if (!job) throw new Error('No eligible automatic job');
  expect(job).toMatchObject(candidate);
  expect((await request('/hostAgents/v1/dockerResult', agent({ id: job.id, status: 'failed', reason: 'pullFailed' }, host.credential))).status).toBe(200);
  expect(await sync()).toEqual({ job: null });
  const history = await requestData(await root.fetch(`${host.path}/executions/${job.id}`), data(dockerJobDetail));
  expect(history).toMatchObject({ mode: 'auto', status: 'failed', reason: 'pullFailed' });
  expect((await root.fetch(path, browser({ window: null }, 'PUT'))).status).toBe(200);
  expect(await requestData(await root.fetch(host.path), data(dockerView))).toMatchObject({ containers: [{ window: null }] });
});

test('daily window is start-inclusive and end-exclusive across midnight and daylight saving transitions', () => {
  const window = { start: '22:00', end: '03:00', timeZone: 'America/New_York' };
  expect(validDockerWindow(window)).toBe(true);
  expect(dockerAutoDeadline(null, new Date('2026-03-08T06:57:00Z'))).toBeNull();
  expect(dockerAutoDeadline(window, new Date('2026-03-08T06:57:00Z'))?.toISOString()).toBe('2026-03-08T07:00:00.000Z');
  expect(dockerAutoDeadline(window, new Date('2026-03-08T07:00:00Z'))).toBeNull();
  expect(dockerAutoDeadline(window, new Date('2026-03-08T02:59:59Z'))).toBeNull();
  expect(dockerAutoDeadline(window, new Date('2026-03-08T03:00:00Z'))?.toISOString()).toBe('2026-03-08T03:10:00.000Z');
});
