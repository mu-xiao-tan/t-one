import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { dockerAutoDeadline, validDockerWindow } from '../../server/providers/agent-docker-policy.js';
import { dockerJob, dockerJobDetail, dockerSyncResponse, dockerView } from '../../server/routes/agent-docker-schemas.js';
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
const identifiers = data(z.object({ ids: z.array(z.uuid()) })).transform((value) => value.ids);
const updateHistory = data(z.array(dockerJob));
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
const secondCandidate = { target: 'f'.repeat(64), containerId: '7'.repeat(64), sourceId: digest, digest: sourceId };
const secondRow = { ...snapshot.containers[0], target: secondCandidate.target, containerId: secondCandidate.containerId,
  sourceId: secondCandidate.sourceId, remoteDigest: secondCandidate.digest, name: 'demo-cache-1', service: 'cache', image: 'redis:stable',
  candidateImage: `docker.io/library/redis@${secondCandidate.digest}` };
const thirdCandidate = { ...candidate, target: '8'.repeat(64), containerId: '9'.repeat(64) };
const thirdRow = { ...snapshot.containers[0], target: thirdCandidate.target, containerId: thirdCandidate.containerId,
  name: 'demo-worker-1', service: 'worker' };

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
  expect(await requestData(await request('/hostAgents/v1/dockerSync', agent({}, host.credential)), data(dockerSyncResponse)))
    .toEqual({ job: null, candidateImage: true, imageCheck: true });
  expect((await request(host.path)).status).toBe(401);
  expect((await request(`${host.path}/confirmUpdates`, browser({ targets: [candidate] }))).status).toBe(401);
  expect(await requestData(await request('/hostAgents/v1/dockerSync', agent({ snapshot }, windows.credential)), data(dockerSyncResponse))).toEqual({ job: null });
  expect(await requestData(await root.fetch(windows.path), data(dockerView))).toMatchObject({ availability: 'unsupported', containers: [] });
  expect((await request('/hostAgents/v1/dockerSync', agent({ snapshot: { ...snapshot, containers: [snapshot.containers[0], snapshot.containers[0]] } }, host.credential))).status).toBe(400);
  await requestData(await request('/hostAgents/v1/dockerSync', agent({ snapshot }, host.credential)), data(dockerSyncResponse));

  const userSecret = randomUUID();
  const { permissionSets } = app.container.resolve(authorizationToken);
  const key = 'docker-viewer';
  const grants = [
    { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
    { resource: { type: 'page', id: 'infraBook.hostAgents' }, actions: [{ action: 'access' }] },
    { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [{ action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([host.serverId]) } } }] },
  ];
  await permissionSets.create({ key, grants });
  const username = 'docker_viewer';
  expect((await root.fetch('/users', browser({ username, name: 'Docker viewer', email: 'docker-viewer@example.test', password: userSecret,
    roleScopes: { app: [key] } }))).status).toBe(201);
  const viewer = await signIn(testApp, { username, password: userSecret });
  expect(await requestData(await viewer.fetch(host.path), data(dockerView))).toMatchObject({ canUpdate: false, containers: [{ target }] });
  expect((await viewer.fetch(windows.path)).status).toBe(404);
  expect((await viewer.fetch(`${host.path}/${target}/confirmUpdate`, browser({ containerId, sourceId, digest }))).status).toBe(403);
  expect((await viewer.fetch(`${host.path}/confirmUpdates`, browser({ targets: [candidate] }))).status).toBe(403);
  expect((await viewer.fetch(`${windows.path}/confirmUpdates`, browser({ targets: [candidate] }))).status).toBe(404);
  expect(await requestData(await root.fetch(`${host.path}/executions`), updateHistory)).toEqual([]);
  expect((await viewer.fetch('/agentDockerWorkflows/executions')).status).toBe(403);

  const updateGrant = (serverId: string) => ({ resource: { type: 'composite', id: 'infraBook.agentDocker' },
    actions: [{ action: 'update', policy: { type: 'composite', scopes: { servers: selection.records([serverId]) } } }] });
  const batch = `${host.path}/confirmUpdates`;
  const input = { targets: [candidate] };
  await permissionSets.update(key, { key, grants: [...grants, updateGrant(windows.serverId)] });
  expect((await viewer.fetch(batch, browser(input))).status).toBe(403);
  expect(await requestData(await root.fetch(`${host.path}/executions`), updateHistory)).toEqual([]);

  await permissionSets.update(key, { key, grants: [...grants, updateGrant(host.serverId)] });
  const operationKey = `${Date.now()}.${randomUUID()}`;
  const ids = await requestData(await viewer.fetch(batch, browser(input, 'POST', operationKey)), identifiers);
  expect(ids).toHaveLength(1);
  await permissionSets.update(key, { key, grants });
  const rejectedReplay = await viewer.fetch(batch, browser(input, 'POST', operationKey));
  expect(rejectedReplay.status).toBe(403);
  const history = await requestData(await root.fetch(`${host.path}/executions`), updateHistory);
  expect(history.map(({ id, status }) => ({ id, status }))).toEqual([{ id: ids[0], status: 'waiting' }]);
});

test('exposes a read-only image check but refuses to queue its digest even for root', async ({ request, testApp }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const host = await bind(root, request, 'Read-only Docker image check');
  const imageCheck = { status: 'different', checkedAt: new Date().toISOString() };
  const report = { ...snapshot, containers: [{ ...snapshot.containers[0], eligibility: 'unmanaged', imageCheck }] };
  expect(await requestData(await request('/hostAgents/v1/dockerSync', agent({ snapshot: report }, host.credential)), data(dockerSyncResponse)))
    .toEqual({ job: null });
  expect(await requestData(await root.fetch(host.path), data(dockerView)))
    .toMatchObject({ canUpdate: true, containers: [{ target, imageCheck, remoteDigest: digest, eligibility: 'unmanaged' }] });
  expect((await root.fetch(`${host.path}/${target}/confirmUpdate`, browser({ containerId, sourceId, digest }))).status).toBe(409);
  expect((await root.fetch(`${host.path}/confirmUpdates`, browser({ targets: [candidate] }))).status).toBe(409);
  expect(await requestData(await root.fetch(`${host.path}/executions`), updateHistory)).toEqual([]);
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

test('rejects an entire batch if any candidate is stale, invalid, or belongs to another server', async ({ request, testApp }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const host = await bind(root, request, 'Batch Docker');
  const other = await bind(root, request, 'Other Docker');
  const submit = `${host.path}/confirmUpdates`;
  const pair = { ...snapshot, containers: [...snapshot.containers, secondRow] };
  const publish = async (input: typeof snapshot, credential: string) =>
    requestData(await request('/hostAgents/v1/dockerSync', agent({ snapshot: input }, credential)), data(dockerSyncResponse));
  await publish(snapshot, host.credential);
  await publish({ ...snapshot, containers: [secondRow] }, other.credential);
  const foreign = await root.fetch(submit, browser({ targets: [candidate, secondCandidate] }));
  expect(foreign.status).toBe(409);
  expect(await foreign.json()).toMatchObject({ error: { reason: 'AGENT_DOCKER_CHANGED' } });
  await publish(pair, host.credential);
  expect(await requestData(await root.fetch(host.path), data(dockerView))).toMatchObject({ containers: [{ target }, { candidateImage: secondRow.candidateImage }] });
  const stale = await root.fetch(submit, browser({ targets: [candidate, { ...secondCandidate, digest }] }));
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ error: { reason: 'AGENT_DOCKER_CHANGED' } });
  for (const targets of [[], [candidate, { ...candidate, digest: sourceId }],
    [{ ...candidate, serverId: other.serverId }],
    Array.from({ length: 17 }, (_, i) => ({ ...candidate, target: i.toString(16).padStart(64, '0') }))]) {
    expect((await root.fetch(submit, browser({ targets }))).status).toBe(400);
  }
  expect(await requestData(await root.fetch(`${host.path}/executions`), updateHistory)).toEqual([]);
  expect(await requestData(await root.fetch(`${other.path}/executions`), updateHistory)).toEqual([]);
  expect(await publish(pair, host.credential)).toMatchObject({ job: null });
});

test('reuses an active candidate, queues only once per batch receipt, and serializes device claims', async ({ request, testApp }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const host = await bind(root, request, 'Serial Docker batch');
  const pair = { ...snapshot, containers: [...snapshot.containers, secondRow, thirdRow] };
  const sync = (value = pair) => request('/hostAgents/v1/dockerSync', agent({ snapshot: value }, host.credential)).then((response) => requestData(response, data(dockerSyncResponse)));
  const finish = async (id: string) => expect((await request('/hostAgents/v1/dockerResult', agent({ id, status: 'succeeded', reason: null }, host.credential))).status).toBe(200);
  const submit = `${host.path}/confirmUpdates`;
  expect(await sync()).toMatchObject({ job: null });
  const firstId = await requestData(await root.fetch(`${host.path}/${target}/confirmUpdate`, browser({ containerId, sourceId, digest })), identifier);
  const firstClaim = await sync();
  expect(firstClaim).toMatchObject({ job: { ...candidate, id: firstId } });
  const input = { targets: [candidate, secondCandidate, thirdCandidate] };
  const key = `${Date.now()}.${randomUUID()}`;
  const accepted = await root.fetch(submit, browser(input, 'POST', key));
  expect(accepted.headers.get('Idempotency-Replayed')).toBe('false');
  const ids = await requestData(accepted, identifiers);
  expect(ids[0]).toBe(firstId);
  expect(new Set(ids).size).toBe(3);
  const executions = `${host.path}/executions`;
  const waiting = await requestData(await root.fetch(executions), updateHistory);
  expect(waiting).toHaveLength(3);
  expect(waiting).toEqual(expect.arrayContaining([
    expect.objectContaining({ ...secondCandidate, id: ids[1], mode: 'manual', status: 'waiting' }),
    expect.objectContaining({ ...thirdCandidate, id: ids[2], mode: 'manual', status: 'waiting' }),
  ]));
  expect(await sync()).toEqual(firstClaim);
  const elapsed = Date.now() + 19 * 60_000;
  vi.setSystemTime(elapsed);
  try {
    await finish(firstId);
    const waitingForRegistry = pair.containers.map((row) => ({ ...row, eligibility: 'digestUnavailable', remoteDigest: null }));
    expect(await sync({ ...pair, containers: waitingForRegistry })).toEqual({ job: null });
    const stillWaiting = await requestData(await root.fetch(executions), updateHistory);
    expect(stillWaiting.filter(({ status }) => status === 'waiting').map(({ id }) => id).sort()).toEqual(ids.slice(1).sort());
    const { job: next } = await sync();
    if (!next) throw new Error('No batch job survived the initial backlog');
    expect([ids[1], ids[2]]).toContain(next.id);
    expect(next).toMatchObject(next.id === ids[1] ? secondCandidate : thirdCandidate);
    expect(Date.parse(next.deadline)).toBe(elapsed + 10 * 60_000);
    expect((await sync()).job).toEqual(next);
    const lastElapsed = elapsed + 20 * 60_000;
    vi.setSystemTime(lastElapsed);
    await finish(next.id);
    const lastId = next.id === ids[1] ? ids[2] : ids[1];
    expect(await sync()).toMatchObject({ job: { ...(lastId === ids[1] ? secondCandidate : thirdCandidate), id: lastId,
      deadline: new Date(lastElapsed + 10 * 60_000).toISOString() } });
    await finish(lastId);
  } finally {
    vi.useRealTimers();
  }
  const replay = await root.fetch(submit, browser(input, 'POST', key));
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  expect(await requestData(replay, identifiers)).toEqual(ids);
  const conflict = await root.fetch(submit, browser({ targets: [candidate] }, 'POST', key));
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ error: { reason: 'OPERATION_CONFLICT' } });
  const history = await requestData(await root.fetch(executions), updateHistory);
  expect(history.map(({ id, status }) => ({ id, status }))).toEqual(expect.arrayContaining(ids.map((id) => ({ id, status: 'succeeded' }))));
  expect(history).toHaveLength(3);
});

test('accepts all sixteen candidates and rejects an overflowing batch without queuing a subset', async ({ request, testApp }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const host = await bind(root, request, 'Bounded Docker batch');
  const submit = `${host.path}/confirmUpdates`;
  const rows = Array.from({ length: 18 }, (_, i) => ({
    ...snapshot.containers[0], target: i.toString(16).padStart(64, '0'), name: `docker-${i}`, service: `service-${i}`,
  }));
  const toTargets = (containers: typeof rows) => ({ targets: containers.map(({ target, containerId, sourceId }) => ({ target, containerId, sourceId, digest })) });
  const sync = (containers: typeof rows) => request('/hostAgents/v1/dockerSync', agent({ snapshot: { ...snapshot, containers } }, host.credential))
    .then((response) => requestData(response, data(dockerSyncResponse)));
  expect(await sync(rows.slice(0, 16))).toMatchObject({ job: null });
  const ids = await requestData(await root.fetch(submit, browser(toTargets(rows.slice(0, 16)))), identifiers);
  expect(new Set(ids).size).toBe(16);
  const first = await sync(rows.slice(0, 16));
  expect(ids).toContain(first.job?.id);
  expect(await sync(rows.slice(2))).toEqual(first);
  const full = await root.fetch(submit, browser(toTargets(rows.slice(-2))));
  expect(full.status).toBe(400);
  expect(await full.json()).toMatchObject({ error: { reason: 'AGENT_DOCKER_QUEUE_FULL' } });
  const history = await requestData(await root.fetch(`${host.path}/executions`), updateHistory);
  expect(history.map(({ id }) => id).sort()).toEqual([...ids].sort());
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
