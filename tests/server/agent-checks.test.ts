import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { databaseManagerToken } from '@nocobase/db';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { createStandaloneServer } from '../../server/standalone.js';
import { compactCheckHistory } from '../../server/providers/agent-checks-history.js';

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
  const trendPath = (serverId: string) => `${path}/agents/${serverId}/trend?hours=1`;
  expect((await request(trendPath(a.id), { method: 'GET' })).status).toBe(401);
  await reason(await operator.fetch(trendPath(b.id)), 404, 'AGENT_CHECK_NOT_FOUND');
  const authorizedTrend = await operator.fetch(trendPath(a.id));
  expect(authorizedTrend.status).toBe(200);
  expect(await authorizedTrend.json()).toMatchObject({ data: { points: [] } });
  expect((await operator.fetch(path, mutation({ ...body(process, [a.id]), expectedRevision: revision }, 'PATCH'))).status).toBe(404);
  expect((await operator.fetch(`${path}?expectedRevision=${revision}`, mutation(undefined, 'DELETE'))).status).toBe(404);

  const legacyPolicy = { processNames: ['named-service'], probeUrls: ['https://status.company.net/health'], thresholds: { cpu: null, memory: null, disk: null }, notify: false };
  await app.container.resolve(databaseManagerToken).repository('infraHostMonitorPolicies').createOne({ values: { ...legacyPolicy, serverId: a.id, revision: 1 } });
  expect(await (await operator.fetch(`${checkApi}/targets/${a.id}/legacy`)).json()).toMatchObject({ data: [
    { label: 'named-service', target: { kind: 'process', name: 'named-service' } }, { target: { ...web, statusMax: 299 } },
  ], meta: { total: 2 } });
  expect((await operator.fetch(`${checkApi}/targets/${b.id}/legacy`)).status).toBe(404);
  expect(await (await admin.fetch(`/hostAgents/${a.id}/monitoring`)).json()).toMatchObject({ data: { policy: { revision: 1, ...legacyPolicy } } });
  for (const target of [
    { ...web, host: '192.168.0.1' }, { ...web, host: 'check.local' }, { ...web, host: 'https://user@status.company.net' }, { ...web, statusMin: 500 },
    { kind: 'tcp', host: 'status.company.net', port: '20-25' }, { ...process, name: '/usr/bin/web-service' },
  ]) expect((await admin.fetch(checkApi, mutation(body(target, [a.id])))).status).toBe(400);
});

test('negotiates short network checks while keeping other and old-device assignments available', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { id, credential } = await bind(admin, request, 'Compatible Agent');
  const tcp = { kind: 'tcp', host: 'status.company.net', port: 443 };
  for (const target of [web, tcp]) {
    expect((await admin.fetch(checkApi, mutation({ ...body(target, [id]), intervalSeconds: 9 }))).status).toBe(400);
    expect((await admin.fetch(checkApi, mutation({ ...body(target, [id]), intervalSeconds: 10 }))).status).toBe(201);
  }
  expect((await admin.fetch(checkApi, mutation({ ...body(process, [id]), intervalSeconds: 10 }))).status).toBe(400);
  expect((await admin.fetch(checkApi, mutation(body(process, [id])))).status).toBe(201);
  const oldPoll = await request(assignmentApi, device(credential));
  const newPoll = await request(`${assignmentApi}?version=2`, device(credential));
  expect(oldPoll.status).toBe(200);
  expect(newPoll.status).toBe(200);
  expect(await oldPoll.json()).toMatchObject({ data: { checks: [{ target: web, intervalSeconds: 30 }, { target: tcp, intervalSeconds: 30 }, { target: process, intervalSeconds: 60 }] } });
  expect(await newPoll.json()).toMatchObject({ data: { checks: [{ target: web, intervalSeconds: 10 }, { target: tcp, intervalSeconds: 10 }, { target: process, intervalSeconds: 60 }] } });
});

const listResponse = (data: unknown[]) => ({ data, meta: { total: data.length, page: 1, pageSize: 20 } });

test('retains real observations at configured resolutions, rolls up once, and expires raw and aggregate views independently', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const agent = await bind(admin, request, 'Retention Agent');
  const db = app.container.resolve(databaseManagerToken);
  const hostRetention = [{ maxAgeSeconds: 86_400, bucketSeconds: 10 }, { maxAgeSeconds: 604_800, bucketSeconds: 60 }];
  const checkRetention = [{ maxAgeSeconds: 3_600, bucketSeconds: 10 }, { maxAgeSeconds: 7_200, bucketSeconds: 60 }];
  await db.repository('infraAgentDefaults').createOne({ values: { id: 'monitoring', revision: 1, heartbeatSeconds: null, hostRetention, checkRetention } });
  const created = await admin.fetch(checkApi, mutation({ ...body(web, [agent.id]), intervalSeconds: 10 }));
  expect(created.status).toBe(201);
  const { id, revision } = expectation.parse(await created.json()).data;
  const { data: { checks: [assignment] } } = assignmentResponse.parse(await (await request(`${assignmentApi}?version=2`, device(agent.credential))).json());
  const paths = `${checkApi}/${id}/agents/${agent.id}`;
  const startedAt = Math.ceil(Date.now() / 7_200_000) * 7_200_000;
  const originalAt = Date.now();
  const postResult = (data: object) => request(`${reportApi}?version=2`, device(agent.credential, data));
  const window = (from: number, to: number) => `${paths}/trend?${new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString() })}`;
  try {
    vi.setSystemTime(startedAt + 1_000);
    expect(await (await admin.fetch(`${paths}/buckets`)).json()).toEqual(listResponse([]));
    const observation = { assignmentId: assignment.id, revision, observationId: randomUUID(), durationMs: 20, outcome: 'reachable', httpStatus: 204 };
    expect((await postResult(observation)).status).toBe(200);
    expect((await postResult(observation)).status).toBe(200);
    await reason(await postResult({ ...observation, observationId: randomUUID() }), 429, 'AGENT_CHECK_RESULT_TOO_SOON');
    vi.setSystemTime(startedAt + 11_000);
    expect((await postResult({ ...observation, observationId: randomUUID(), durationMs: 70, httpStatus: 503 })).status).toBe(200);
    vi.setSystemTime(startedAt + 21_000);
    expect((await postResult({ ...observation, observationId: randomUUID(), durationMs: 30, outcome: 'blocked', httpStatus: undefined })).status).toBe(200);
    expect(await (await admin.fetch(`${paths}/buckets`)).json()).toMatchObject({ data: [
      { bucketSeconds: 10, success: 0, failure: 0, unknown: 1, duration: { avg: 30, min: 30, max: 30 } },
      { bucketSeconds: 10, success: 0, failure: 1, unknown: 0 },
      { bucketSeconds: 10, success: 1, failure: 0, unknown: 0 },
    ], meta: { total: 3 } });
    expect(await (await admin.fetch(window(startedAt + 5_000, startedAt + 11_000))).json()).toEqual({ data: {
      windowStart: startedAt + 5_000, windowEnd: startedAt + 11_000, points: [
        { at: startedAt, bucketSeconds: 10, success: 1, failure: 0, unknown: 0, duration: { avg: 20, min: 20, max: 20 } },
        { at: startedAt + 10_000, bucketSeconds: 10, success: 0, failure: 1, unknown: 0, duration: { avg: 70, min: 70, max: 70 } },
      ],
    } });
    expect((await admin.fetch(window(startedAt + 10_000, startedAt))).status).toBe(400);
    expect((await admin.fetch(`${paths}/trend?days=1&hours=1`)).status).toBe(400);
    vi.setSystemTime(startedAt + 3_660_000);
    await compactCheckHistory(db, Date.now());
    await compactCheckHistory(db, Date.now());
    expect(await (await admin.fetch(`${paths}/history`)).json()).toEqual(listResponse([]));
    expect(await (await admin.fetch(`${paths}/buckets`)).json()).toMatchObject({ data: [{ at: new Date(startedAt).toISOString(), bucketSeconds: 60,
      success: 1, failure: 1, unknown: 1, duration: { avg: 40, min: 20, max: 70 } }], meta: { total: 1 } });
    const inside = await admin.fetch(window(startedAt + 45_000, startedAt + 46_000));
    expect(inside.status).toBe(200);
    expect(await inside.json()).toEqual({ data: { windowStart: startedAt + 45_000, windowEnd: startedAt + 46_000, points: [
      { at: startedAt, bucketSeconds: 60, success: 1, failure: 1, unknown: 1, duration: { avg: 40, min: 20, max: 70 } },
    ] } });
    expect(await (await admin.fetch(window(startedAt + 60_000, startedAt + 61_000))).json()).toMatchObject({ data: { points: [] } });
    expect((await postResult({ ...observation, observationId: randomUUID(), durationMs: 100 })).status).toBe(200);
    // 趋势窗口的结束时刻不包含在内；推进后，新桶纳入汇总。
    expect(await (await admin.fetch(window(startedAt + 3_600_000, startedAt + 3_660_000))).json()).toMatchObject({ data: { points: [] } });
    vi.setSystemTime(startedAt + 3_661_000);
    expect(await (await admin.fetch(`${paths}/trend?days=365`)).json()).toMatchObject({ data: { points: [
      { success: 2, failure: 1, unknown: 1, duration: { avg: 55, min: 20, max: 100 } },
    ] } });
    vi.setSystemTime(startedAt + 10_920_000);
    expect(await (await admin.fetch(window(startedAt, startedAt + 60_000))).json()).toMatchObject({ data: { points: [] } });
    await compactCheckHistory(db, Date.now());
    expect(await (await admin.fetch(`${paths}/buckets`)).json()).toEqual(listResponse([]));
  } finally {
    vi.setSystemTime(originalAt);
  }
});

test('retires only a verified equivalent target and continues existing fault/recovery alert state for opted-in hosts', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const agent = await bind(admin, request, 'Legacy migration Agent');
  const db = app.container.resolve(databaseManagerToken);
  const target = { ...web, statusMax: 299, legacyAuthority: 'status.company.net' };
  const url = 'https://status.company.net/health';
  const untouched = 'other-process';
  const thresholds = { cpu: 80, memory: null, disk: null };
  const policyPath = `/hostAgents/${agent.id}/monitoring`;
  await db.repository('infraHostMonitorPolicies').createOne({ values: { serverId: agent.id, revision: 1, processNames: [untouched], probeUrls: [url], thresholds, notify: true } });
  const result = await admin.fetch(checkApi, mutation(body(target, [agent.id])));
  expect(result.status).toBe(201);
  const { id, revision } = expectation.parse(await result.json()).data;
  expect(assignmentResponse.parse(await (await request(assignmentApi, device(agent.credential))).json()).data.checks).toEqual([]);
  const { data: { checks: [assigned] } } = assignmentResponse.parse(await (await request(`${assignmentApi}?version=2`, device(agent.credential))).json());
  const path = `${checkApi}/${id}/agents/${agent.id}/retireLegacy`;
  const legacyKey = `probe:${url}`;
  const originalAt = Date.now();
  const beat = { os: 'linux', arch: 'amd64', build: 'standard', version: '2.1.0', appliedRevision: 0, intervalSeconds: 30 };
  const post = (httpStatus: number) => request(`${reportApi}?version=2`, device(agent.credential, {
    assignmentId: assigned.id, revision, observationId: randomUUID(), outcome: 'reachable', durationMs: 42, httpStatus,
  }));
  try {
    const unverified = await admin.fetch(path, mutation({ expectedRevision: revision, expectedPolicyRevision: 1, legacyKey }));
    expect(unverified.status).toBe(400);
    expect(await unverified.json()).toMatchObject({ error: { reason: 'AGENT_CHECK_LEGACY_UNVERIFIED' } });
    for (const offset of [0, 60_000, 120_000]) {
      vi.setSystemTime(originalAt + offset);
      expect((await request('/hostAgents/v1/heartbeat', device(agent.credential, beat))).status).toBe(200);
      const live = { at: Date.now(), revision: 1, resources: null,
        processes: { complete: true, tracked: [{ name: untouched, state: 'running' }], cpu: [], memory: [] },
        probes: [{ url, status: 503, durationMs: 40, error: null }],
      };
      expect((await request('/hostAgents/v1/monitoring', device(agent.credential, { id: randomUUID(), samples: [], live }))).status).toBe(200);
      expect((await post(offset === 120_000 ? 204 : 503)).status).toBe(200);
    }
    expect(await (await admin.fetch(policyPath)).json()).toMatchObject({ data: { events: [{ key: legacyKey, state: 'fault' }], policy: { probeUrls: [url] } } });
    const retire = mutation({ expectedRevision: revision, expectedPolicyRevision: 1, legacyKey });
    const retired = await admin.fetch(path, retire);
    expect(retired.status).toBe(200);
    expect((await admin.fetch(path, retire)).headers.get('idempotency-replayed')).toBe('true');
    expect(await (await admin.fetch(policyPath)).json()).toMatchObject({ data: { policy: { revision: 2, notify: true, thresholds, processNames: [untouched], probeUrls: [] } } });
    expect(await (await admin.fetch(`${checkApi}/${id}`)).json()).toMatchObject({ data: { recipients: [{ notify: true, retirement: null, retiredLegacyAt: expect.any(String) }] } });
    for (const offset of [180_000, 240_000, 300_000]) {
      vi.setSystemTime(originalAt + offset);
      expect((await request('/hostAgents/v1/heartbeat', device(agent.credential, beat))).status).toBe(200);
      expect((await post(204)).status).toBe(200);
    }
    expect(await (await admin.fetch(policyPath)).json()).toMatchObject({ data: { events: [
      { key: `check:${assigned.id}`, state: 'recovered' }, { key: legacyKey, state: 'fault' },
    ] } });
  } finally {
    vi.setSystemTime(originalAt);
  }
});
