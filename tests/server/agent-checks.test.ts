import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { expect } from 'vitest';
import { z } from 'zod';
import { createStandaloneServer } from '../../server/standalone.js';

const test = createAppTest({ createServer: createStandaloneServer, connections: ['main'],
  config: { app: { publicOrigin: 'http://localhost' }, auth: { secret: 'test-only-agent-checks-secret-for-isolated-database' } } });
const checkApi = '/agentChecks';
const assignmentApi = '/hostAgents/v1/checkAssignments';
const reportApi = '/hostAgents/v1/checkResults';
const process = { kind: 'process', name: 'web-service' };
const web = { kind: 'http', scheme: 'https', host: 'status.company.net', port: 443, path: '/health', statusMin: 200, statusMax: 204 };
const body = (target: unknown, serverIds: string[]) => ({ label: 'Service availability', target, serverIds, intervalSeconds: 60, timeoutSeconds: 4, enabled: true });
const mutation = (data: unknown, method = 'POST') => ({ method, headers: { origin: 'http://localhost', 'content-type': 'application/json',
  'Idempotency-Key': `${Date.now()}.${randomUUID()}` }, ...(data !== undefined && { body: JSON.stringify(data) }) });
const device = (credential?: string, data: unknown = {}) => ({ method: 'POST', headers: { 'content-type': 'application/json',
  ...(credential && { Authorization: `Bearer ${credential}` }) }, body: JSON.stringify(data) });
const expectation = z.object({ data: z.object({ id: z.uuid(), revision: z.number() }) });
const assignmentResponse = z.object({ data: z.object({ checks: z.array(z.object({ id: z.uuid(), revision: z.number(), target: z.unknown() })) }) });
type Send = (path: string, options: RequestInit) => Promise<Response>;

async function bind(admin: TestSession, request: Send, name: string) {
  const create = await admin.fetch('/inventory/servers', mutation({ values: { name } }));
  expect(create.status).toBe(201);
  const { id } = z.object({ data: z.object({ id: z.uuid() }) }).parse(await create.json()).data;
  const invite = await admin.fetch(`/hostAgents/${id}/invite`, mutation({}));
  expect(invite.status).toBe(200);
  const { token } = z.object({ data: z.object({ token: z.string() }) }).parse(await invite.json()).data;
  const enrollment = await request('/hostAgents/v1/enroll', device(undefined, { token }));
  expect(enrollment.status).toBe(200);
  const { credential } = z.object({ data: z.object({ credential: z.string() }) }).parse(await enrollment.json()).data;
  const heartbeat = await request('/hostAgents/v1/heartbeat', device(credential, { os: 'linux', arch: 'amd64', build: 'standard', version: '2.1.0', appliedRevision: 0, intervalSeconds: 30 }));
  expect(heartbeat.status).toBe(200);
  return { id, credential };
}

async function reason(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { reason: code } });
}

test('accepts independent reports, keeps one failure partial, rejects foreign and stale assignments, and preserves idempotency', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await bind(admin, request, 'Check Agent A');
  const b = await bind(admin, request, 'Check Agent B');
  const c = await bind(admin, request, 'Unassigned Agent C');
  const create = mutation(body(web, [a.id, b.id]));
  const created = await admin.fetch(checkApi, create);
  expect(created.status).toBe(201);
  const { id, revision } = expectation.parse(await created.json()).data;
  expect(revision).toBe(1);
  const replay = await admin.fetch(checkApi, create);
  expect(replay.headers.get('idempotency-replayed')).toBe('true');
  expect(await replay.json()).toEqual({ data: { id, revision } });
  expect((await request(assignmentApi, device())).status).toBe(401);

  const read = async (credential: string) => assignmentResponse.parse(await (await request(assignmentApi, device(credential))).json()).data.checks;
  const [checkA] = await read(a.credential);
  const [checkB] = await read(b.credential);
  expect(checkA).toMatchObject({ revision, target: web });
  expect(checkB).toMatchObject({ revision, target: web });
  expect(checkA.id).not.toBe(checkB.id);
  expect(await read(c.credential)).toEqual([]);
  const report = (assignmentId: string, httpStatus: number) => ({ assignmentId, revision, observationId: randomUUID(), durationMs: 42, outcome: 'reachable', httpStatus });
  const failed = report(checkA.id, 205);
  await reason(await request(reportApi, device(c.credential, failed)), 404, 'AGENT_CHECK_NOT_FOUND');
  expect((await request(reportApi, device(a.credential, failed))).status).toBe(200);
  expect((await request(reportApi, device(a.credential, failed))).status).toBe(200);
  await reason(await request(reportApi, device(a.credential, { ...failed, httpStatus: 200 })), 409, 'AGENT_CHECK_OBSERVATION_CONFLICT');
  const path = `${checkApi}/${id}`;
  expect(await (await admin.fetch(path)).json()).toMatchObject({ data: { status: 'partial', recipients: expect.arrayContaining([
    expect.objectContaining({ id: a.id, status: 'down' }), expect.objectContaining({ id: b.id, status: 'unreported' }),
  ]) } });

  const good = report(checkB.id, 204);
  expect((await request(reportApi, device(b.credential, good))).status).toBe(200);
  const list = await (await admin.fetch(checkApi)).json();
  expect(list).toMatchObject({ data: [{ id, status: 'partial', recipients: expect.arrayContaining([
    expect.objectContaining({ id: a.id, status: 'down' }), expect.objectContaining({ id: b.id, status: 'up' }),
  ]) }], meta: { total: 1 } });
  const history = (serverId: string) => admin.fetch(`${path}/agents/${serverId}/history`);
  expect(await (await history(a.id)).json()).toMatchObject({ meta: { total: 1 }, data: [{ status: 'down', durationMs: 42, httpStatus: 205 }] });
  expect(await (await history(b.id)).json()).toMatchObject({ meta: { total: 1 }, data: [{ status: 'up', durationMs: 42, httpStatus: 204 }] });
  expect((await history(c.id)).status).toBe(404);
  expect((await admin.fetch(`/hostAgents/${a.id}/revoke`, mutation({}))).status).toBe(200);
  expect(await (await admin.fetch(path)).json()).toMatchObject({ data: { status: 'partial', recipients: expect.arrayContaining([
    expect.objectContaining({ id: a.id, status: 'offline' }), expect.objectContaining({ id: b.id, status: 'up' }),
  ]) } });
  expect(await (await history(a.id)).json()).toMatchObject({ meta: { total: 1 } });
  const pause = mutation({ enabled: false, expectedRevision: revision }, 'PATCH');
  expect(await (await admin.fetch(path, pause)).json()).toEqual({ data: { id, revision: 2 } });
  expect((await admin.fetch(path, pause)).headers.get('idempotency-replayed')).toBe('true');
  expect(await read(b.credential)).toEqual([]);
  await reason(await request(reportApi, device(b.credential, good)), 409, 'AGENT_CHECK_CHANGED');
  await reason(await admin.fetch(path, mutation({ enabled: true, expectedRevision: 1 }, 'PATCH')), 409, 'AGENT_CHECK_CHANGED');
  expect(await (await admin.fetch(path)).json()).toMatchObject({ data: { status: 'paused' } });
  expect(await (await history(a.id)).json()).toMatchObject({ meta: { total: 1 } });
  const remove = mutation(undefined, 'DELETE');
  expect((await admin.fetch(`${path}?expectedRevision=2`, remove)).status).toBe(204);
  expect((await admin.fetch(`${path}?expectedRevision=2`, remove)).headers.get('idempotency-replayed')).toBe('true');
  expect((await history(b.id)).status).toBe(404);
});

test('projects only authorized hosts, requires Configure on all affected hosts, and keeps legacy configuration unchanged', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await bind(admin, request, 'Visible checks Agent');
  const b = await bind(admin, request, 'Hidden checks Agent');
  const authz = app.container.resolve(authorizationToken);
  await authz.permissionSets.create({ key: 'scoped-checks', grants: [
    { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
    { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [{ action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([a.id]) } } }] },
    { resource: { type: 'composite', id: 'infraBook.hostAgents' }, actions: [{ action: 'configure', policy: { type: 'composite', scopes: { servers: selection.records([a.id, b.id]) } } }] },
  ] });
  const secret = randomUUID();
  const username = 'agent_checks_scoped';
  expect((await admin.fetch('/users', mutation({ username, name: username, email: `${username}@example.test`, password: secret, roleScopes: { app: ['scoped-checks'] } }))).status).toBe(201);
  const operator = await signIn(testApp, { username, password: secret });
  expect((await request(checkApi, { method: 'GET' })).status).toBe(401);
  const targets = await operator.fetch(`${checkApi}/targets`);
  expect(await targets.json()).toEqual({ data: [{ id: a.id, name: 'Visible checks Agent', os: 'linux' }], meta: { total: 1 } });
  expect((await operator.fetch(checkApi, mutation(body(process, [b.id])))).status).toBe(404);
  const both = await admin.fetch(checkApi, mutation(body(process, [a.id, b.id])));
  const { id, revision } = expectation.parse(await both.json()).data;
  const onlyHidden = await admin.fetch(checkApi, mutation(body(process, [b.id])));
  const hidden = expectation.parse(await onlyHidden.json()).data.id;
  const path = `${checkApi}/${id}`;
  const detail = await operator.fetch(path);
  const text = await detail.text();
  expect(text).not.toContain('Hidden checks Agent');
  expect(text).not.toContain(b.id);
  expect(JSON.parse(text)).toMatchObject({ data: { canManage: false, recipients: [{ id: a.id }] } });
  expect((await operator.fetch(`${checkApi}/${hidden}`)).status).toBe(404);
  expect((await operator.fetch(`${path}/agents/${b.id}/history`)).status).toBe(404);
  expect((await operator.fetch(path, mutation({ ...body(process, [a.id]), expectedRevision: revision }, 'PATCH'))).status).toBe(404);
  expect((await operator.fetch(`${path}?expectedRevision=${revision}`, mutation(undefined, 'DELETE'))).status).toBe(404);

  const legacyInput = { expectedRevision: 0, processNames: ['named-service'], probeUrls: ['https://status.company.net/health'], thresholds: { cpu: null, memory: null, disk: null }, notify: false };
  expect((await admin.fetch(`/hostAgents/${a.id}/monitoring`, mutation(legacyInput, 'PUT'))).status).toBe(200);
  expect(await (await operator.fetch(`${checkApi}/targets/${a.id}/legacy`)).json()).toMatchObject({ data: [
    { label: 'named-service', target: { kind: 'process', name: 'named-service' } }, { target: { ...web, statusMax: 299 } },
  ], meta: { total: 2 } });
  expect((await operator.fetch(`${checkApi}/targets/${b.id}/legacy`)).status).toBe(404);
  expect(await (await admin.fetch(`/hostAgents/${a.id}/monitoring`)).json()).toMatchObject({ data: { policy: { revision: 1, processNames: legacyInput.processNames, probeUrls: legacyInput.probeUrls } } });
  for (const target of [
    { ...web, host: '192.168.0.1' }, { ...web, host: 'check.local' }, { ...web, host: 'https://user@status.company.net' }, { ...web, statusMin: 500 },
    { kind: 'tcp', host: 'status.company.net', port: '20-25' }, { ...process, name: '/usr/bin/web-service' },
  ]) expect((await admin.fetch(checkApi, mutation(body(target, [a.id])))).status).toBe(400);
});
