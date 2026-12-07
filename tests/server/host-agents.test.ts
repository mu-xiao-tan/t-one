import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { databaseManagerToken } from '@nocobase/db';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { createStandaloneServer } from '../../server/standalone.js';
import { compactMonitoring } from '../../server/providers/host-agent-monitor-history.js';
import { defaultMonitoringPolicy } from '../../server/routes/host-agent-monitoring-schemas.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  connections: ['main'],
  config: { app: { publicOrigin: 'http://localhost' }, auth: { secret: 'isolated-host-agent-integration-secret' } },
});
const credentials = z.object({ credential: z.string().regex(/^tad_[A-Za-z0-9_-]{43}$/) });
const invitations = z.object({ token: z.string().regex(/^tai_[A-Za-z0-9_-]{43}$/), expiresAt: z.iso.datetime() });
const browserRequest = (body: unknown, method = 'POST') => ({
  method, headers: { origin: 'http://localhost', 'content-type': 'application/json', 'Idempotency-Key': `${Date.now()}.${randomUUID()}` },
  body: JSON.stringify(body),
});
const deviceRequest = (body?: unknown, credential?: string) => ({
  method: 'POST', headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(credential ? { Authorization: `Bearer ${credential}` } : {}) },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
});
const ping = (appliedRevision = 0, intervalSeconds = 30, version = '1.0.0') => ({ appliedRevision, intervalSeconds, version, os: 'linux', arch: 'amd64', build: 'standard' });
const path = (id: string) => `/hostAgents/${id}`;

async function createServer(session: TestSession, name: string) {
  const response = await session.fetch('/inventory/servers', browserRequest({ values: { name } }));
  expect(response.status).toBe(201);
  return z.object({ data: z.object({ id: z.string() }) }).parse(await response.json()).data.id;
}

async function createInvite(session: TestSession, id: string) {
  const response = await session.fetch(`${path(id)}/invite`, browserRequest({}));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return z.object({ data: invitations }).parse(await response.json()).data;
}

async function enroll(send: (path: string, init: RequestInit) => Promise<Response>, token: string) {
  const response = await send('/hostAgents/v1/enroll', deviceRequest({ token }));
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toBe('no-store');
  return z.object({ data: credentials }).parse(await response.json()).data.credential;
}

async function reason(response: Response, status: number, expected: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { reason: expected } });
}

const history = z.object({ data: z.array(z.object({ kind: z.string(), action: z.string(), serverId: z.string(), recordId: z.string().nullable() })), meta: z.object({ total: z.number() }) });

test('enrolls at most once, invalidates replaced, expired and revoked invitations, and blocks removal while bound', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await createServer(admin, 'Enrollment A');
  const b = await createServer(admin, 'Enrollment B');
  const initial = await admin.fetch(path(a));
  expect(await initial.json()).toMatchObject({ data: { state: 'unbound', lastSeen: null } });
  const old = await createInvite(admin, a);
  const replacement = await createInvite(admin, a);
  expect(replacement.token).not.toBe(old.token);
  await reason(await request('/hostAgents/v1/enroll', deviceRequest({ token: old.token })), 401, 'HOST_AGENT_INVALID_INVITE');

  const submissions = await Promise.all([1, 2].map(() => request('/hostAgents/v1/enroll', deviceRequest({ token: replacement.token }))));
  expect(submissions.map(({ status }) => status).sort()).toEqual([200, 401]);
  const winner = submissions.find(({ status }) => status === 200);
  if (!winner) throw new Error('No successful enrollment');
  const credential = z.object({ data: credentials }).parse(await winner.json()).data.credential;
  await reason(await request('/hostAgents/v1/enroll', deviceRequest({ token: replacement.token })), 401, 'HOST_AGENT_INVALID_INVITE');
  const pending = await admin.fetch(path(a));
  expect(await pending.json()).toMatchObject({ data: { state: 'pending', inviteExpiresAt: null, version: null, lastSeen: null } });
  await reason(await admin.fetch(`${path(a)}/invite`, browserRequest({})), 400, 'HOST_AGENT_ALREADY_BOUND');
  await reason(await admin.fetch(`/inventory/servers/${a}/remove`, browserRequest({})), 400, 'HOST_AGENT_REVOKE_REQUIRED');

  const expired = await createInvite(admin, b);
  // Force a database date into the past without shifting session or receipt expiry clocks.
  await app.container.resolve(databaseManagerToken).repository('infraHostAgentBindings').updateMany({
    filter: { serverId: b, status: 'invited' }, values: { inviteExpiresAt: '2000-01-01T00:00:00.000Z' },
  });
  await reason(await request('/hostAgents/v1/enroll', deviceRequest({ token: expired.token })), 401, 'HOST_AGENT_INVALID_INVITE');
  const inviteB = await createInvite(admin, b);
  const credentialB = await enroll(request, inviteB.token);
  expect((await request('/hostAgents/v1/heartbeat', deviceRequest(ping(), credentialB))).status).toBe(200);
  expect((await request('/hostAgents/v1/heartbeat', deviceRequest(ping(), credential))).status).toBe(200);
  const revoke = browserRequest({});
  expect(await (await admin.fetch(`${path(a)}/revoke`, revoke)).json()).toMatchObject({ data: { state: 'revoked', version: '1.0.0' } });
  const replay = await admin.fetch(`${path(a)}/revoke`, revoke);
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  expect((await replay.json()).data.state).toBe('revoked');
  await reason(await request('/hostAgents/v1/heartbeat', deviceRequest(ping(), credential)), 401, 'HOST_AGENT_INVALID_CREDENTIAL');
  await reason(await request('/hostAgents/v1/policy', deviceRequest(undefined, credential)), 401, 'HOST_AGENT_INVALID_CREDENTIAL');
  expect((await request('/hostAgents/v1/policy', deviceRequest(undefined, credentialB))).status).toBe(200);
  const audit = await admin.fetch(`${path(a)}/history`);
  const text = await audit.text();
  expect(text).not.toContain(credential);
  expect(text).not.toContain(replacement.token);
  expect(history.parse(JSON.parse(text)).data.map(({ action }) => action)).toEqual(['revoke', 'enroll', 'invite', 'replaceInvite', 'invite']);
  expect((await admin.fetch(`/inventory/servers/${a}/remove`, browserRequest({}))).status).toBe(200);
  const definitions = await admin.fetch('/hostAgentWorkflows/definitions');
  expect(await definitions.json()).toMatchObject({ data: expect.arrayContaining([
    { description: expect.objectContaining({ key: 'hostAgentBinding', initial: 'invited' }), parameters: {}, diagram: expect.any(String) },
    { description: expect.objectContaining({ key: 'hostAgentUpdate', initial: 'waiting' }), parameters: {}, diagram: expect.any(String) },
    { description: expect.objectContaining({ key: 'agentDockerUpdate', initial: 'waiting' }), parameters: {}, diagram: expect.stringContaining('waiting') },
  ]) });
  expect(await (await admin.fetch('/hostAgentWorkflows/executions?pageSize=1')).json()).toMatchObject({ data: expect.any(Array), meta: { page: 1, pageSize: 1, total: 9 } });
});

test('uses both ordinary inventory scope and each management scope; device credentials cannot access the browser API', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await createServer(admin, 'Scoped server A');
  const b = await createServer(admin, 'Scoped server B');
  const c = await createServer(admin, 'Scoped server C');
  const authz = app.container.resolve(authorizationToken);
  await authz.permissionSets.create({ key: 'host-agent-scoped', grants: [
    { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
    { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [{ action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([a, b]) } } }] },
    { resource: { type: 'composite', id: 'infraBook.hostAgents' }, actions: [{ action: 'bind', policy: { type: 'composite', scopes: { servers: selection.records([a, c]) } } }] },
  ] });
  const userSecret = randomUUID();
  for (const [username, set] of [['t_one_host_scoped', 'host-agent-scoped'], ['t_one_host_member', 'member']]) {
    expect((await admin.fetch('/users', browserRequest({ username, name: username, email: `${username}@example.test`, password: userSecret, roleScopes: { app: [set] } }))).status).toBe(201);
  }
  const ordinary = await signIn(testApp, { username: 't_one_host_scoped', password: userSecret });
  const member = await signIn(testApp, { username: 't_one_host_member', password: userSecret });
  const viewOnlyCredential = await enroll(request, (await createInvite(admin, b)).token);
  const hiddenCredential = await enroll(request, (await createInvite(admin, c)).token);
  const resourceSnapshot = { cpuPercent: 12.5, memoryPercent: null, rootDiskPercent: 100 };
  for (const credential of [viewOnlyCredential, hiddenCredential]) {
    expect((await request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), resourceSnapshot }, credential))).status).toBe(200);
  }
  const boundPath = '/hostAgents/boundServers';
  expect((await request(boundPath)).status).toBe(401);
  expect((await member.fetch(boundPath)).status).toBe(403);
  const listed = await ordinary.fetch(boundPath);
  expect(listed.status).toBe(200);
  expect(await listed.json()).toEqual({ data: [{ id: b, name: 'Scoped server B', os: 'linux' }] });
  expect((await request(boundPath, { headers: { Authorization: `Bearer ${viewOnlyCredential}` } })).status).toBe(401);
  expect((await request(path(b))).status).toBe(401);
  expect((await member.fetch(path(b))).status).toBe(403);
  const hidden = await ordinary.fetch(path(c));
  expect(hidden.status).toBe(404);
  expect(await hidden.json()).not.toHaveProperty('data');
  expect((await ordinary.fetch(`${path(c)}/invite`, browserRequest({}))).status).toBe(404);
  expect((await ordinary.fetch(`${path(b)}/invite`, browserRequest({}))).status).toBe(403);
  expect((await ordinary.fetch(`${path(b)}/monitoring`)).status).toBe(200);
  expect((await ordinary.fetch(`${path(c)}/monitoring`)).status).toBe(404);
  expect((await ordinary.fetch(`${path(b)}/monitoring`, browserRequest({}, 'PUT'))).status).toBe(403);
  expect((await request(`${path(b)}/monitoring`, { headers: { Authorization: `Bearer ${viewOnlyCredential}` } })).status).toBe(401);
  expect(await (await ordinary.fetch(path(a))).json()).toMatchObject({ data: { capabilities: { bind: true, configure: false, update: false, history: false } } });
  const viewOnly = await ordinary.fetch(path(b));
  expect(viewOnly.status).toBe(200);
  expect(await viewOnly.json()).toMatchObject({ data: {
    capabilities: { bind: false, configure: false, update: false, history: false },
    resourceSnapshot: { ...resourceSnapshot, reportedAt: expect.any(String), stale: false },
  } });
  for (const [suffix, method] of [['config', 'PUT'], ['update', 'PUT'], ['history', 'GET']]) {
    const result = await ordinary.fetch(`${path(a)}/${suffix}`, method === 'GET' ? undefined : browserRequest({}, method));
    expect(result.status).toBe(403);
  }
  expect((await ordinary.fetch(`${path(b)}/update`, browserRequest({ version: '2.0.0-rc.1' }, 'PUT'))).status).toBe(403);
  expect((await ordinary.fetch('/hostAgents/updateWaves', browserRequest({ serverIds: [b], version: '2.0.0-rc.1' }))).status).toBe(403);
  const credential = await enroll(request, (await createInvite(ordinary, a)).token);
  expect((await request('/hostAgents/v1/heartbeat', deviceRequest(ping(), credential))).status).toBe(200);
  const list = await ordinary.fetch(`/hostAgents?serverIds=${a},${b},${c}`);
  expect(await list.json()).toEqual({ data: {
    [a]: { state: 'online', version: '1.0.0', lastSeen: expect.any(String), canUpdate: false, previewUpdates: false },
    [b]: { state: 'online', version: '1.0.0', lastSeen: expect.any(String), canUpdate: false, previewUpdates: false },
  } });
  expect((await request(path(a), { headers: { Authorization: `Bearer ${credential}` } })).status).toBe(401);
  expect((await request(`/inventory/servers/${a}`, { headers: { Authorization: `Bearer ${credential}` } })).status).toBe(401);
  expect((await ordinary.fetch('/hostAgentWorkflows/executions')).status).toBe(403);
  expect((await admin.fetch('/hostAgents/v1/policy', deviceRequest())).status).toBe(401);
});

test('reports acknowledged config separately, uses confirmed liveness interval, and rejects out-of-range or stale changes', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Agent configuration');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const beat = (body: unknown) => request('/hostAgents/v1/heartbeat', deviceRequest(body, credential));
  expect(await (await beat(ping())).json()).toEqual({ data: { revision: 0, intervalSeconds: null, update: null, acceptsResourceSnapshot: true, acceptsInventoryProfile: true, acceptsPreviewUpdates: true, acceptsMonitoringSeconds: true, monitoring: { ...defaultMonitoringPolicy, telemetryVersion: 1 } } });
  const put = (body: unknown) => admin.fetch(`${path(id)}/config`, browserRequest(body, 'PUT'));
  expect((await put({ intervalSeconds: 4, expectedRevision: 0 })).status).toBe(400);
  expect((await put({ intervalSeconds: 3601, expectedRevision: 0 })).status).toBe(400);
  expect((await put({ intervalSeconds: 5, expectedRevision: 0, url: 'https://other.example' })).status).toBe(400);
  expect(await (await put({ intervalSeconds: 5, expectedRevision: 0 })).json()).toMatchObject({ data: { config: { revision: 1, intervalSeconds: 5, appliedRevision: 0, effectiveIntervalSeconds: 30 } } });
  await reason(await put({ intervalSeconds: 10, expectedRevision: 0 }), 409, 'HOST_AGENT_CONFIG_CHANGED');
  const bindings = app.container.resolve(databaseManagerToken).repository('infraHostAgentBindings');
  const age20Seconds = () => bindings.updateMany({ filter: { serverId: id, status: 'active' }, values: { lastSeen: new Date(Date.now() - 20_000).toISOString() } });
  await age20Seconds();
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { state: 'online' } });
  await reason(await beat(ping(1, 30)), 400, 'HOST_AGENT_INVALID_ACK');
  await reason(await beat(ping(2, 5)), 400, 'HOST_AGENT_INVALID_ACK');
  expect(await (await beat(ping(1, 5))).json()).toEqual({ data: { revision: 1, intervalSeconds: 5, update: null, acceptsResourceSnapshot: true, acceptsInventoryProfile: true, acceptsPreviewUpdates: true, acceptsMonitoringSeconds: true, monitoring: { ...defaultMonitoringPolicy, telemetryVersion: 1 } } });
  await age20Seconds();
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { state: 'offline', version: '1.0.0', config: { appliedRevision: 1, effectiveIntervalSeconds: 5 } } });
  expect((await beat(ping(0, 30, '0.9.0'))).status).toBe(200);
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { state: 'offline', version: '1.0.0', config: { appliedRevision: 1, effectiveIntervalSeconds: 5 } } });
  expect(await (await put({ intervalSeconds: null, expectedRevision: 1 })).json()).toMatchObject({ data: { config: { revision: 2, intervalSeconds: null, appliedRevision: 1, effectiveIntervalSeconds: 5 } } });
  expect(await (await beat(ping(2, 45))).json()).toEqual({ data: { revision: 2, intervalSeconds: null, update: null, acceptsResourceSnapshot: true, acceptsInventoryProfile: true, acceptsPreviewUpdates: true, acceptsMonitoringSeconds: true, monitoring: { ...defaultMonitoringPolicy, telemetryVersion: 1 } } });
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { state: 'online', config: { revision: 2, appliedRevision: 2, effectiveIntervalSeconds: 45 } } });
});

test('replaces complete IP sets only while server inventory synchronization is enabled', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Agent inventory');
  const otherId = await createServer(admin, 'Another server');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const ledgerPath = `/inventory/servers/${id}`;
  const write = async (values: Record<string, unknown>) => admin.fetch(ledgerPath, browserRequest({ values }, 'PATCH'));
  const ledger = async (serverPath = ledgerPath) => {
    const response = await admin.fetch(serverPath);
    expect(response.status).toBe(200);
    return response.json();
  };
  const profile = {
    addresses: { publicIps: ['2001:4860:4860:0:0:0:0:8888', '9.9.9.9'], privateIps: ['fd00::3', '10.0.0.3'] },
    cpu: 12, memoryBytes: 8_500_000_000, systemDiskBytes: 128_000_000_000, os: 'Debian GNU/Linux 13', architecture: 'amd64', kernel: '6.12.1',
  };
  const beat = (inventoryProfile: unknown) => request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), inventoryProfile }, credential));
  expect((await write({ publicIps: ['8.8.8.8', '1.1.1.1'], privateIps: ['10.0.0.2'], bandwidth: 100, disk: 256, notes: '手工备注' })).status).toBe(200);
  expect((await beat(profile)).status).toBe(200);
  expect(await ledger()).toMatchObject({ data: { agentInventorySync: false, publicIps: ['8.8.8.8', '1.1.1.1'], privateIps: ['10.0.0.2'], agentNotes: null } });
  expect((await write({ agentNotes: 'not a device report' })).status).toBe(403);

  expect((await write({ agentInventorySync: true })).status).toBe(200);
  expect((await beat(profile)).status).toBe(200);
  expect(await ledger()).toMatchObject({ data: {
    publicIps: ['2001:4860:4860::8888', '9.9.9.9'], privateIps: ['10.0.0.3', 'fd00::3'], cpu: 12, memory: 8.5, disk: 256,
    os: 'Debian GNU/Linux 13', agentNotes: 'Architecture: amd64\nKernel: 6.12.1', bandwidth: 100, notes: '手工备注',
  } });
  expect(await ledger(`/inventory/servers/${otherId}`)).toMatchObject({ data: { cpu: null, agentNotes: null } });
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { inventoryProfileReportedAt: expect.any(String) } });

  const { addresses: _addresses, ...withoutAddresses } = profile;
  expect((await beat({ ...withoutAddresses, cpu: 16 })).status).toBe(200);
  expect(await ledger()).toMatchObject({ data: { publicIps: ['2001:4860:4860::8888', '9.9.9.9'], cpu: 16 } });
  expect((await beat({ ...profile, addresses: { publicIps: [], privateIps: [] } })).status).toBe(200);
  expect(await ledger()).toMatchObject({ data: { publicIps: [], privateIps: [], cpu: 12 } });
  expect((await write({ agentInventorySync: false })).status).toBe(200);
  expect((await beat(profile)).status).toBe(200);
  expect(await ledger()).toMatchObject({ data: { agentInventorySync: false, publicIps: [], privateIps: [] } });
});

test('uses one fresh volume snapshot for the inventory total and notes without replacing them with legacy or backfilled disk data', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Multi-volume inventory');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const ledger = `/inventory/servers/${id}`;
  const write = (values: Record<string, unknown>) => admin.fetch(ledger, browserRequest({ values }, 'PATCH'));
  const beat = (kernel: string) => request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), inventoryProfile: {
    cpu: 2, architecture: 'amd64', os: 'Test Linux', kernel, systemDiskBytes: 40e9,
  } }, credential));
  const volumes = [
    { id: '1111111111111111', name: '/', totalBytes: 40e9, usedBytes: 20e9 },
    { id: '2222222222222222', name: '/data', totalBytes: 60e9, usedBytes: 15e9 },
  ];
  const now = Date.now();
  const report = (at: number, reportVolumes: typeof volumes) => request('/hostAgents/v1/monitoring', deviceRequest({
    id: randomUUID(), samples: [], live: { at, revision: 0, resources: null, probes: [],
      processes: { complete: true, cpu: [], memory: [], tracked: [] },
      telemetry: { load: null, volumes: reportVolumes, interfaces: [], diskIo: [] } },
  }, credential));
  const read = async () => (await admin.fetch(ledger)).json();
  expect((await write({ disk: 200 })).status).toBe(200);
  expect((await beat('6.12.1')).status).toBe(200);
  expect((await report(now - 4, volumes)).status).toBe(200);
  expect(await read()).toMatchObject({ data: { disk: 200, agentNotes: null } });

  expect((await write({ agentInventorySync: true })).status).toBe(200);
  expect((await beat('6.12.1')).status).toBe(200);
  expect(await read()).toMatchObject({ data: { disk: 200 } });
  expect((await report(now - 2, volumes)).status).toBe(200);
  expect(await read()).toMatchObject({ data: { disk: 100, agentNotes: 'Architecture: amd64\nKernel: 6.12.1\n\n/  20 / 40 GB\n/data  15 / 60 GB' } });
  expect((await beat('6.12.2')).status).toBe(200);
  expect((await report(now - 3, volumes.slice(0, 1))).status).toBe(200);
  expect((await report(now - 1, [])).status).toBe(200);
  expect(await read()).toMatchObject({ data: { disk: 100, agentNotes: 'Architecture: amd64\nKernel: 6.12.2\n\n/  20 / 40 GB\n/data  15 / 60 GB' } });
  const list = await admin.fetch('/inventory/servers?q=Multi-volume');
  expect(await list.json()).toMatchObject({ data: [{ id, disk: 100 }] });
});

test('acknowledges monitoring replays only for the device and keeps backfill out of current state', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Monitoring batch');
  const other = await createServer(admin, 'Separate monitoring binding');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const heartbeat = () => request('/hostAgents/v1/heartbeat', deviceRequest(ping(), credential));
  expect((await heartbeat()).status).toBe(200);
  const policyPath = `${path(id)}/monitoring`;
  const { revision, ...options } = defaultMonitoringPolicy;
  const config = { ...options, expectedRevision: revision, processNames: ['postgres'], probeUrls: ['https://www.nocobase.com/'] };
  const change = (input: unknown) => admin.fetch(policyPath, browserRequest(input, 'PUT'));
  expect((await change(config)).status).toBe(400);
  await app.container.resolve(databaseManagerToken).repository('infraHostMonitorPolicies').createOne({ values: {
    serverId: id, revision, ...options, processNames: config.processNames, probeUrls: config.probeUrls,
  } });
  const threshold = { notify: false, expectedRevision: revision, thresholds: { cpu: 85, memory: null, disk: null } };
  expect((await change(threshold)).status).toBe(200);
  await reason(await change(threshold), 409, 'HOST_AGENT_MONITORING_CONFIG_CHANGED');
  expect(await (await heartbeat()).json()).toMatchObject({ data: { monitoring: { revision: 1, processNames: config.processNames, probeUrls: config.probeUrls } } });
  const before = await (await admin.fetch(path(id))).json();
  const at = Date.now();
  const minute = Math.floor(at / 60_000) * 60_000;
  const resources = { cpuPercent: 15, memoryPercent: null, rootDiskPercent: 60 };
  const live = { at, revision: 1, resources, processes: { complete: false, cpu: [], memory: [], tracked: [{ name: 'postgres', state: 'stopped' }] },
    probes: [{ url: config.probeUrls[0], status: 204, durationMs: 23, error: null }] };
  const first = { id: randomUUID(), samples: [{ ...resources, at: minute - 60_000 }], live };
  const send = (body: unknown, token = credential) => request('/hostAgents/v1/monitoring', deviceRequest(body, token));
  expect((await send(first, '')).status).toBe(401);
  expect(await (await send(first)).json()).toEqual({ data: { ok: true } });
  expect(await (await send(first)).json()).toEqual({ data: { ok: true } });
  await reason(await send({ ...first, samples: [], live: { ...live, at: at - 1 } }), 409, 'HOST_AGENT_MONITORING_BATCH_MISMATCH');
  const old = { id: randomUUID(), samples: [{ ...resources, at: minute - 120_000 }, { ...resources, at: minute - 60_000, cpuPercent: 99 }], live: { ...live, at: at - 60_000 } };
  expect(await (await send(old)).json()).toEqual({ data: { ok: true } });
  const data = (await (await admin.fetch(policyPath)).json()).data;
  expect(data.live).toMatchObject({ at, stale: false, processes: { tracked: [{ name: 'postgres', state: 'unknown' }] }, probes: live.probes });
  expect(data.historical).toEqual([minute - 120_000, minute - 60_000].map((time) => ({
    at: time, spanSeconds: 60, cpu: { avg: 15, min: 15, max: 15, count: 1 }, memory: null,
    disk: { avg: 60, min: 60, max: 60, count: 1 },
  })));
  expect(data.events).toEqual([]);
  expect((await (await admin.fetch(path(id))).json()).data.lastSeen).toBe(before.data.lastSeen);
  const readOther = await admin.fetch(`${path(other)}/monitoring`);
  expect(await readOther.json()).toMatchObject({ data: { historical: [], live: null } });
  expect((await admin.fetch(`${path(id)}/revoke`, browserRequest({}))).status).toBe(200);
  expect((await send(first)).status).toBe(401);
});

test('compacts minute values into weighted ten-minute history and expires old data', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Monitoring retention');
  const token = await enroll(request, (await createInvite(admin, id)).token);
  expect((await request('/hostAgents/v1/heartbeat', deviceRequest(ping(), token))).status).toBe(200);
  const day = 86_400_000;
  const now = Date.now();
  const at = Math.floor((now - 6 * day) / 600_000) * 600_000;
  const samples = [0, 20, null].map((value, i) => ({ at: at + i * 60_000, cpuPercent: value, memoryPercent: null, rootDiskPercent: value }));
  expect((await request('/hostAgents/v1/monitoring', deviceRequest({ id: randomUUID(), samples }, token))).status).toBe(200);
  const db = app.container.resolve(databaseManagerToken);
  await compactMonitoring(db, now + 2 * day);
  await compactMonitoring(db, now + 2 * day);
  const view = await admin.fetch(`${path(id)}/monitoring?days=30`);
  const tally = { avg: 10, min: 0, max: 20, count: 2 };
  expect(await view.json()).toMatchObject({ data: { historical: [{ at, spanSeconds: 600, cpu: tally, memory: null, disk: tally }] } });
  expect(await db.query().selectFrom('infraHostMonitorSamples').where('serverId', '=', id).exists()).toBe(false);
  await compactMonitoring(db, now + 31 * day);
  expect(await (await admin.fetch(`${path(id)}/monitoring?days=30`)).json()).toMatchObject({ data: { historical: [] } });
});

test('keeps expanded minute history separate from latest data and compacts only valid dimension values', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Linux extended telemetry');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const options = (body: unknown) => deviceRequest(body, credential);
  expect(await (await request('/hostAgents/v1/heartbeat', options(ping()))).json()).toMatchObject({ data: { monitoring: { telemetryVersion: 1 } } });
  const now = Date.now();
  const at = Math.floor((now - 3_600_000) / 600_000) * 600_000;
  const key = 'network:1234567890abcdef';
  const ethernet = { id: key.slice(8), name: 'eth0', rxBytes: 65_536, txBytes: 0,
    rxBytesPerSecond: 0, txBytesPerSecond: null, rxLinkBitsPerSecond: 1_000_000_000, txLinkBitsPerSecond: 1_000_000_000 };
  const root = { id: '1234567890abcdef', name: '/', totalBytes: 100, usedBytes: 100 };
  const storage = { id: '0123456789abcdef', name: '/data', totalBytes: 300, usedBytes: 0 };
  const telemetry = { load: { one: 1, five: 2, fifteen: 3 }, volumes: [root, storage],
    interfaces: [ethernet], diskIo: [{ id: '1234567890abcdef', name: 'sda', readBytesPerSecond: null, writeBytesPerSecond: 3 }] };
  const resources = { cpuPercent: 20, memoryPercent: 21, rootDiskPercent: 25 };
  const send = (body: unknown) => request('/hostAgents/v1/monitoring', options(body));
  const latest = { at: now, revision: 0, resources, telemetry, processes: { complete: true, cpu: [], memory: [], tracked: [] }, probes: [] };
  const historyAt = (index: number) => at + 60_000 * index;
  const volumes = [telemetry.volumes, [], [{ ...root, usedBytes: 0 }, { ...storage, usedBytes: 100 }]];
  const batch = { id: randomUUID(), live: latest, samples: [0, null, 30].map((rate, i) => ({ at: historyAt(i), ...resources,
    telemetry: { ...telemetry, volumes: volumes[i], interfaces: [{ ...ethernet, rxBytesPerSecond: rate }] } })) };
  expect((await send({ ...batch, samples: [{ at, ...resources, telemetry: { ...telemetry, interfaces: [ethernet, ethernet] } }] })).status).toBe(400);
  expect((await send({ ...batch, samples: [{ at, ...resources, telemetry: { ...telemetry, volumes: [{ ...root, usedBytes: 101 }] } }] })).status).toBe(400);
  expect((await send(batch)).status).toBe(200);
  expect((await send(batch)).status).toBe(200);
  await reason(await send({ ...batch, samples: batch.samples.slice(1) }), 409, 'HOST_AGENT_MONITORING_BATCH_MISMATCH');
  const read = (query: string, days = 30) => admin.fetch(`${path(id)}/monitoring?days=${days}&telemetry=${encodeURIComponent(query)}`);
  const totalKey = 'volume:total';
  const rootKey = 'volume:1234567890abcdef';
  const liveAndCatalog = await read('catalog');
  expect(liveAndCatalog.status).toBe(200);
  expect(await liveAndCatalog.json()).toMatchObject({ data: { os: 'linux', live: { telemetry, stale: false }, telemetryHistory: { points: [], choices: expect.arrayContaining([
    { key, name: 'eth0' }, { key: rootKey, name: '/' }, { key: 'volume:0123456789abcdef', name: '/data' },
    { key: totalKey, name: totalKey }, { key: 'disk:1234567890abcdef', name: 'sda' }, { key: 'load', name: 'load' },
  ]) } } });
  const fixed = (value: number) => ({ avg: value, min: value, max: value, count: 3 });
  const point = { at, spanSeconds: 600, metrics: [{ avg: 15, min: 0, max: 30, count: 2 }, null, fixed(65_536), fixed(0), fixed(1_000_000_000), fixed(1_000_000_000)] };
  expect(await (await read(key)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [point] }, historical: [{ at, cpu: { avg: 20, count: 3 } }] } });
  const capacityPoint = (time: number, spanSeconds: number, count: number) => ({ at: time, spanSeconds, metrics: [
    { avg: 25, min: 25, max: 25, count }, { avg: 100, min: 100, max: 100, count }, { avg: 400, min: 400, max: 400, count },
    null, null, null,
  ] });
  expect(await (await read(totalKey, 1)).json()).toMatchObject({ data: { telemetryHistory: {
    choices: [], points: [capacityPoint(at, 60, 1), capacityPoint(historyAt(2), 60, 1)],
  } } });
  const totalPoint = capacityPoint(at, 600, 2);
  expect(await (await read(totalKey)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [totalPoint] } } });
  const rootPoint = { at, spanSeconds: 600, metrics: [
    { avg: 50, min: 0, max: 100, count: 2 }, { avg: 50, min: 0, max: 100, count: 2 }, { avg: 100, min: 100, max: 100, count: 2 },
    null, null, null,
  ] };
  expect(await (await read(rootKey)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [rootPoint] } } });
  const db = app.container.resolve(databaseManagerToken);
  await compactMonitoring(db, now + 8 * 86_400_000);
  expect(await (await read(key)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [point] } } });
  expect(await (await read(totalKey)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [totalPoint] } } });
  expect(await (await read(rootKey)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [rootPoint] } } });
  expect(await db.query().selectFrom('infraHostTelemetrySamples').where('serverId', '=', id).exists()).toBe(false);
  expect(await (await read('catalog')).json()).toMatchObject({ data: { telemetryHistory: { choices: expect.arrayContaining([{ key: totalKey, name: totalKey }]) } } });

  const dimensions = Array.from({ length: 8 }, (_, i) => ({ id: i.toString(16).padStart(16, '0'), name: `local-${i}` }));
  const fullTelemetry = {
    load: telemetry.load,
    volumes: dimensions.map((dimension) => ({ ...dimension, totalBytes: 400, usedBytes: 0 })),
    interfaces: dimensions.map((dimension) => ({ ...ethernet, ...dimension })),
    diskIo: dimensions.map((dimension) => ({ ...dimension, readBytesPerSecond: null, writeBytesPerSecond: null })),
  };
  const fullSample = { at: Math.floor(now / 60_000) * 60_000 - 60_000, ...resources, telemetry: fullTelemetry };
  expect((await send({ id: randomUUID(), samples: [fullSample] })).status).toBe(200);
  const fullCatalog = (await (await read('catalog')).json()).data.telemetryHistory.choices;
  expect(fullCatalog).toHaveLength(26);
  expect(fullCatalog).toEqual(expect.arrayContaining([
    { key: 'load', name: 'load' }, { key: totalKey, name: totalKey },
    ...['volume', 'network', 'disk'].flatMap((kind) => dimensions.map(({ id, name }) => ({ key: `${kind}:${id}`, name }))),
  ]));
  expect(await (await read(totalKey, 1)).json()).toMatchObject({ data: { telemetryHistory: { points: [{
    at: fullSample.at, spanSeconds: 60, metrics: [
      { avg: 0, min: 0, max: 0, count: 1 }, { avg: 0, min: 0, max: 0, count: 1 }, { avg: 3200, min: 3200, max: 3200, count: 1 },
      null, null, null,
    ],
  }] } } });

  await compactMonitoring(db, now + 31 * 86_400_000);
  expect(await (await read(key)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [] } } });
  expect(await (await read(totalKey)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [] } } });
});

test('keeps only the latest accepted resource snapshot and ages it independently of liveness', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Latest resource snapshot');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const beat = (body: unknown, token = credential) => request('/hostAgents/v1/heartbeat', deviceRequest(body, token));
  const detailData = z.object({ data: z.record(z.string(), z.unknown()) });
  const detail = async () => {
    const response = await admin.fetch(path(id));
    expect(response.status).toBe(200);
    return detailData.parse(await response.json()).data;
  };
  // 只拨动 Date，不暂停请求超时；保留登录、邀请和提交凭据使用的真实时间基准。
  const startedAt = Date.now();
  const at = (millis: number) => new Date(startedAt + millis);
  vi.setSystemTime(at(0));
  try {
    expect((await beat(ping())).status).toBe(200);
    expect(await detail()).toMatchObject({ state: 'online', resourceSnapshot: null });
    expect((await admin.fetch(`${path(id)}/config`, browserRequest({ intervalSeconds: 5, expectedRevision: 0 }, 'PUT'))).status).toBe(200);

    const first = { cpuPercent: 0, memoryPercent: 67.5, rootDiskPercent: null };
    expect((await beat({ ...ping(1, 5), resourceSnapshot: first })).status).toBe(200);
    expect((await detail()).resourceSnapshot).toEqual({ ...first, reportedAt: at(0).toISOString(), stale: false });

    vi.setSystemTime(at(1000));
    const second = { cpuPercent: 100, memoryPercent: null, rootDiskPercent: 25.25 };
    expect((await beat({ ...ping(1, 5), resourceSnapshot: second })).status).toBe(200);
    const fresh = { ...second, reportedAt: at(1000).toISOString(), stale: false };
    expect((await detail()).resourceSnapshot).toEqual(fresh);

    vi.setSystemTime(at(500));
    expect((await beat({ ...ping(1, 5), resourceSnapshot: first })).status).toBe(200);
    expect(await detail()).toMatchObject({ lastSeen: at(1000).toISOString(), resourceSnapshot: fresh });

    vi.setSystemTime(at(2000));
    await reason(await beat({ ...ping(1, 30), resourceSnapshot: first }), 400, 'HOST_AGENT_INVALID_ACK');
    expect((await beat({ ...ping(0, 30), resourceSnapshot: first })).status).toBe(200);
    expect(await detail()).toMatchObject({ lastSeen: at(1000).toISOString(), resourceSnapshot: fresh });

    expect((await admin.fetch(`${path(id)}/config`, browserRequest({ intervalSeconds: null, expectedRevision: 1 }, 'PUT'))).status).toBe(200);
    vi.setSystemTime(at(15_999));
    expect((await beat(ping(2, 45))).status).toBe(200);
    expect(await detail()).toMatchObject({ lastSeen: at(15_999).toISOString(), resourceSnapshot: fresh });
    vi.setSystemTime(at(16_000));
    expect(await detail()).toMatchObject({ state: 'online', resourceSnapshot: { ...fresh, stale: true } });

    const revoke = await admin.fetch(`${path(id)}/revoke`, browserRequest({}));
    expect(revoke.status).toBe(200);
    expect(await revoke.json()).toMatchObject({ data: { state: 'revoked', resourceSnapshot: null } });
    const revoked = await app.container.resolve(databaseManagerToken).repository('infraHostAgentBindings').findOne({ filter: { serverId: id, status: 'revoked' } });
    expect(revoked).toMatchObject({ resourceCpuPercent: null, resourceMemoryPercent: null, resourceRootDiskPercent: null, resourceReportedAt: null, resourceExpiresAt: null });

    const newCredential = await enroll(request, (await createInvite(admin, id)).token);
    await reason(await beat({ ...ping(2, 45), resourceSnapshot: first }), 401, 'HOST_AGENT_INVALID_CREDENTIAL');
    expect((await beat(ping(2, 45), newCredential)).status).toBe(200);
    expect(await detail()).toMatchObject({ state: 'online', resourceSnapshot: null });
    const audit = await admin.fetch(`${path(id)}/history`);
    expect(audit.status).toBe(200);
    expect(history.parse(await audit.json()).data.map(({ action }) => action)).toEqual([
      'enroll', 'invite', 'revoke', 'configure', 'configure', 'enroll', 'invite',
    ]);
  } finally {
    vi.useRealTimers();
  }
});

test('rejects malformed or empty resource snapshots without accepting the heartbeat', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Invalid resource snapshot');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  for (const resourceSnapshot of [
    null,
    { cpuPercent: null, memoryPercent: null, rootDiskPercent: null },
    { cpuPercent: 15, rootDiskPercent: null },
    { cpuPercent: -1, memoryPercent: 50, rootDiskPercent: null },
    { cpuPercent: 101, memoryPercent: null, rootDiskPercent: null },
    { cpuPercent: null, memoryPercent: '50', rootDiskPercent: null },
    { cpuPercent: null, memoryPercent: null, rootDiskPercent: 5, reportedAt: '2000-01-01T00:00:00.000Z' },
  ]) {
    const result = await request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), resourceSnapshot }, credential));
    expect(result.status).toBe(400);
  }
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { state: 'pending', lastSeen: null, resourceSnapshot: null } });
});

test('records both Windows profiles without accepting a Linux compatibility build', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const build of ['standard', 'compat'] as const) {
    const id = await createServer(admin, `Windows ${build}`);
    const credential = await enroll(request, (await createInvite(admin, id)).token);
    const beat = (os: string) => request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), os, build }, credential));
    if (build === 'compat') {
      expect((await beat('linux')).status).toBe(400);
    }
    expect((await beat('windows')).status).toBe(200);
    expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { state: 'online', os: 'windows', arch: 'amd64', build } });
  }
});

test('negotiates Windows monitoring after heartbeat and reads history and live process data', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Windows monitoring');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const monitoring = `${path(id)}/monitoring`;
  const config = { expectedRevision: 0, thresholds: { cpu: 90, memory: null, disk: null }, notify: false };
  expect((await admin.fetch(monitoring, browserRequest(config, 'PUT'))).status).toBe(400);
  const heartbeat = () => request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), os: 'windows', build: 'compat' }, credential));
  expect((await heartbeat()).status).toBe(200);
  await app.container.resolve(databaseManagerToken).repository('infraHostMonitorPolicies').createOne({ values: {
    serverId: id, revision: 0, processNames: ['notepad.exe'], probeUrls: ['https://example.com/'], thresholds: defaultMonitoringPolicy.thresholds, notify: false,
  } });
  expect((await admin.fetch(monitoring, browserRequest(config, 'PUT'))).status).toBe(200);
  expect(await (await heartbeat()).json()).toMatchObject({ data: { monitoring: { revision: 1, processNames: ['notepad.exe'] } } });
  const at = Date.now();
  const resources = { cpuPercent: 11, memoryPercent: 22, rootDiskPercent: 33 };
  const tracked = [{ name: 'notepad.exe', state: 'running' }];
  const probes = [{ url: 'https://example.com/', status: 200, durationMs: 50, error: null }];
  const telemetry = { load: { one: 1, five: 2, fifteen: 3 }, volumes: [], interfaces: [], diskIo: [] };
  const batch = { id: randomUUID(), samples: [{ at: Math.floor(at / 60_000) * 60_000, ...resources, telemetry }],
    live: { at, revision: 1, resources, processes: { complete: true, tracked, cpu: [], memory: [] }, probes, telemetry } };
  expect((await request('/hostAgents/v1/monitoring', deviceRequest(batch, credential))).status).toBe(200);
  expect(await (await admin.fetch(monitoring)).json()).toMatchObject({ data: {
    os: 'windows', live: { resources, processes: { tracked }, probes, stale: false, telemetry: { ...telemetry, load: null } },
    historical: [{ cpu: { avg: 11, count: 1 }, memory: { avg: 22 }, disk: { avg: 33 } }],
  } });
  expect(await (await admin.fetch(`${monitoring}?telemetry=load`)).json()).toMatchObject({ data: { telemetryHistory: { choices: [], points: [] } } });
});

test('scopes update offers and results to the selected device, records replay once, and does not confuse policy reads with heartbeats', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await createServer(admin, 'Wave A');
  const b = await createServer(admin, 'Wave B');
  const credA = await enroll(request, (await createInvite(admin, a)).token);
  const credB = await enroll(request, (await createInvite(admin, b)).token);
  const plan = (version: string | null) => admin.fetch(`${path(a)}/update`, browserRequest({ version }, 'PUT'));
  await reason(await plan('2.0.0-rc.1'), 400, 'HOST_AGENT_PREVIEW_UPDATES_REQUIRED');
  expect((await plan('https://other.example')).status).toBe(400);
  expect((await (await plan('2.0.0')).json()).data.update).toMatchObject({ version: '2.0.0', status: 'waiting', enabled: true });
  const getPolicy = (credential: string) => request('/hostAgents/v1/policy', deviceRequest(undefined, credential));
  const response = await getPolicy(credA);
  expect(response.status).toBe(200);
  const offer = z.object({ data: z.object({ update: z.object({ id: z.string(), version: z.literal('2.0.0') }) }) }).parse(await response.json()).data.update;
  expect(await (await getPolicy(credB)).json()).toEqual({ data: { update: null } });
  expect(await (await admin.fetch(path(a))).json()).toMatchObject({ data: { state: 'pending', lastSeen: null } });
  const result = (credential: string, status: string, version = offer.version) => request('/hostAgents/v1/updateResult', deviceRequest({ ...offer, version, status, message: 'Untrusted device message' }, credential));
  await reason(await result(credB, 'updating'), 404, 'HOST_AGENT_UPDATE_NOT_FOUND');
  await reason(await result(credA, 'updating', '2.0.1'), 404, 'HOST_AGENT_UPDATE_NOT_FOUND');
  expect(await (await result(credA, 'updating')).json()).toEqual({ data: { ok: true } });
  expect(await (await plan(null)).json()).toMatchObject({ data: { update: { id: offer.id, status: 'updating', enabled: false } } });
  expect(await (await getPolicy(credA)).json()).toEqual({ data: { update: null } });
  for (const stage of ['pendingStart', 'succeeded', 'succeeded', 'updating']) {
    expect(await (await result(credA, stage)).json()).toEqual({ data: { ok: true } });
  }
  await reason(await result(credA, 'rolledBack'), 409, 'HOST_AGENT_RESULT_CONFLICT');
  expect(await (await admin.fetch(path(a))).json()).toMatchObject({ data: { update: { id: offer.id, status: 'unknown', enabled: false, message: null } } });
  expect((await request('/hostAgents/v1/heartbeat', deviceRequest(ping(0, 30, '2.0.0'), credA))).status).toBe(200);
  expect(await (await admin.fetch(path(a))).json()).toMatchObject({ data: { update: { id: offer.id, status: 'succeeded', enabled: false } } });
  const events = await (await admin.fetch(`${path(a)}/history`)).text();
  expect(events).not.toContain('Untrusted device message');
  expect(history.parse(JSON.parse(events)).data.filter(({ kind }) => kind === 'update').map(({ action }) => action)).toEqual(['succeeded', 'pendingStart', 'pause', 'updating', 'assign']);
  expect((await request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), extra: 'x'.repeat(16_384) }, credA))).status).toBe(413);
});

test('acknowledges a late download failure without changing a paused update or blocking its replacement', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Paused Agent download');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const assign = (version: string | null) => admin.fetch(`${path(id)}/update`, browserRequest({ version }, 'PUT'));
  const readOffer = async () => z.object({ data: z.object({ update: z.object({ id: z.string(), version: z.string() }) }) })
    .parse(await (await request('/hostAgents/v1/policy', deviceRequest(undefined, credential))).json()).data.update;
  const report = (offer: Awaited<ReturnType<typeof readOffer>>, status: string) => request('/hostAgents/v1/updateResult', deviceRequest({ ...offer, status }, credential));

  expect((await assign('2.0.0')).status).toBe(200);
  const paused = await readOffer();
  expect((await assign(null)).status).toBe(200);
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { update: { id: paused.id, status: 'paused', enabled: false } } });
  expect((await assign('2.0.1')).status).toBe(200);

  for (let i = 0; i < 2; i++) {
    const acknowledgement = await report(paused, 'failed');
    expect(acknowledgement.status).toBe(200);
    expect(await acknowledgement.json()).toEqual({ data: { ok: true } });
  }
  await reason(await report(paused, 'updating'), 409, 'HOST_AGENT_RESULT_CONFLICT');
  const replacement = await readOffer();
  expect(replacement.version).toBe('2.0.1');
  expect((await report(replacement, 'updating')).status).toBe(200);
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { update: { id: replacement.id, status: 'updating' } } });
  const events = history.parse(await (await admin.fetch(`${path(id)}/history`)).json()).data;
  expect(events.filter(({ recordId }) => recordId === paused.id).map(({ action }) => action)).toEqual(['pause', 'assign']);
});

test('applies a selected update wave atomically and preserves its first receipt', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await createServer(admin, 'Update wave A');
  const b = await createServer(admin, 'Update wave B');
  const invalid = await createServer(admin, 'Unbound wave member');
  const send = (init: RequestInit) => admin.fetch('/hostAgents/updateWaves', init);
  const credentialA = await enroll(request, (await createInvite(admin, a)).token);
  const credentialB = await enroll(request, (await createInvite(admin, b)).token);
  const read = (credential: string) => request('/hostAgents/v1/policy', deviceRequest(undefined, credential));
  await reason(await send(browserRequest({ serverIds: [a, b, invalid], version: '2.4.0' })), 400, 'HOST_AGENT_ACTIVE_REQUIRED');
  expect(await (await read(credentialA)).json()).toEqual({ data: { update: null } });
  expect(await (await read(credentialB)).json()).toEqual({ data: { update: null } });
  const operation = browserRequest({ serverIds: [b, a], version: '2.4.0' });
  const first = await send(operation);
  expect(first.status).toBe(200);
  const wave = z.object({ data: z.object({ waveId: z.string(), serverIds: z.array(z.string()) }) }).parse(await first.json()).data;
  expect(wave.serverIds).toEqual([a, b].sort());
  const replay = await send(operation);
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  expect(await replay.json()).toEqual({ data: wave });
  const policy = z.object({ data: z.object({ update: z.object({ id: z.string(), version: z.literal('2.4.0') }) }) });
  const offerA = policy.parse(await (await read(credentialA)).json()).data.update;
  const offerB = policy.parse(await (await read(credentialB)).json()).data.update;
  expect(offerA.id).not.toBe(offerB.id);
  expect(await (await admin.fetch(path(a))).json()).toMatchObject({ data: { update: { id: offerA.id, waveId: wave.waveId } } });
  expect(await (await admin.fetch(path(b))).json()).toMatchObject({ data: { update: { id: offerB.id, waveId: wave.waveId } } });
});

test('isolates signed update targets by the latest accepted heartbeat capability, not the reported version', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Preview update channel');
  const credential = await enroll(request, (await createInvite(admin, id)).token);
  const rc = '2.0.0-rc.2';
  const current = (revision = 0, interval = 30) => ping(revision, interval, '2.0.0-rc.1');
  const beat = (body: unknown) => request('/hostAgents/v1/heartbeat', deviceRequest(body, credential));
  const assign = (version: string | null) => admin.fetch(`${path(id)}/update`, browserRequest({ version }, 'PUT'));
  const policy = () => request('/hostAgents/v1/policy', deviceRequest(undefined, credential));
  const offerShape = z.object({ data: z.object({ update: z.object({ id: z.string(), version: z.literal(rc) }) }) });

  expect(await (await beat(current())).json()).toMatchObject({ data: { acceptsPreviewUpdates: true, update: null } });
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { version: '2.0.0-rc.1', previewUpdates: false } });
  await reason(await assign(rc), 400, 'HOST_AGENT_PREVIEW_UPDATES_REQUIRED');
  expect((await assign('2.0.0')).status).toBe(200);
  expect(await (await policy()).json()).toMatchObject({ data: { update: { version: '2.0.0' } } });

  const config = await admin.fetch(`${path(id)}/config`, browserRequest({ intervalSeconds: 45, expectedRevision: 0 }, 'PUT'));
  expect(config.status).toBe(200);
  expect((await beat({ ...current(1, 45), previewUpdates: 'true' })).status).toBe(400);
  expect(await (await beat({ ...current(1, 45), previewUpdates: true })).json()).toMatchObject({ data: { update: null } });
  expect(await (await admin.fetch(`/hostAgents?serverIds=${id}`)).json()).toMatchObject({ data: { [id]: { canUpdate: true, previewUpdates: true } } });
  await reason(await assign('2.0.1'), 400, 'HOST_AGENT_STABLE_UPDATES_REQUIRED');
  for (const invalid of ['2.0.0-rc.0', '2.0.0-rc.01', '2.0.0-rc.1+build', '2.0.0-beta.1']) {
    expect((await assign(invalid)).status).toBe(400);
  }
  const assignment = await assign(rc);
  expect(assignment.status).toBe(200);
  expect(await assignment.json()).toMatchObject({ data: { previewUpdates: true, update: { version: rc, status: 'waiting' } } });
  const offer = offerShape.parse(await (await policy()).json()).data.update;

  expect(await (await beat(current())).json()).toMatchObject({ data: { update: null } });
  expect(await (await policy()).json()).toEqual({ data: { update: offer } });
  expect(await (await beat(current(1, 45))).json()).toMatchObject({ data: { update: null } });
  expect(await (await policy()).json()).toEqual({ data: { update: null } });
  expect(await (await admin.fetch(`/hostAgents?serverIds=${id}`)).json()).toMatchObject({ data: { [id]: { canUpdate: true, previewUpdates: false } } });
  expect(await (await admin.fetch(path(id))).json()).toMatchObject({ data: { previewUpdates: false, update: { ...offer, status: 'waiting' } } });
  await reason(await assign(rc), 400, 'HOST_AGENT_PREVIEW_UPDATES_REQUIRED');
  const result = (status: string) => request('/hostAgents/v1/updateResult', deviceRequest({ ...offer, status }, credential));
  await reason(await result('updating'), 409, 'HOST_AGENT_RESULT_CONFLICT');

  expect(await (await beat({ ...current(1, 45), previewUpdates: true })).json()).toMatchObject({ data: { update: offer } });
  expect((await result('updating')).status).toBe(200);
  expect(await (await beat(current(1, 45))).json()).toMatchObject({ data: { update: null } });
  expect((await assign(null)).status).toBe(200);
  for (const stage of ['pendingStart', 'succeeded', 'succeeded', 'updating']) {
    expect((await result(stage)).status).toBe(200);
  }
  expect(await (await admin.fetch(`${path(id)}/history`)).json()).toMatchObject({ data: [
    { action: 'succeeded', version: rc }, { action: 'pendingStart', version: rc }, { action: 'pause', version: rc }, { action: 'updating', version: rc },
    { action: 'assign', version: rc }, { action: 'pause', version: '2.0.0' }, { action: 'configure' },
    { action: 'assign', version: '2.0.0' }, { action: 'enroll' }, { action: 'invite' },
  ] });
});

test('rolls back a mixed update wave without altering prior targets or including unselected test Agents', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const a = await createServer(admin, 'Wave one');
  const b = await createServer(admin, 'Wave two');
  const [preview, stable] = [a, b].sort();
  const unselected = await createServer(admin, 'Wave three');
  const previewCredential = await enroll(request, (await createInvite(admin, preview)).token);
  const stableCredential = await enroll(request, (await createInvite(admin, stable)).token);
  const otherCredential = await enroll(request, (await createInvite(admin, unselected)).token);
  const assign = (version: string) => admin.fetch('/hostAgents/updateWaves', browserRequest({ serverIds: [stable, preview], version }));
  const beat = (credential: string, previewUpdates: boolean) => request('/hostAgents/v1/heartbeat', deviceRequest({ ...ping(), previewUpdates }, credential));
  const policy = (credential: string) => request('/hostAgents/v1/policy', deviceRequest(undefined, credential));
  const rc = '2.0.0-rc.2';
  const waves = app.container.resolve(databaseManagerToken).repository('infraHostAgentWaves');
  const previousWaves = await waves.count();

  expect((await beat(previewCredential, true)).status).toBe(200);
  expect((await beat(stableCredential, false)).status).toBe(200);
  expect((await beat(otherCredential, true)).status).toBe(200);
  const original = await admin.fetch(`${path(preview)}/update`, browserRequest({ version: '2.0.0-rc.1' }, 'PUT'));
  expect(original.status).toBe(200);
  const originalPolicy = await (await policy(previewCredential)).json();
  expect(originalPolicy).toMatchObject({ data: { update: { version: '2.0.0-rc.1' } } });

  await reason(await assign(rc), 400, 'HOST_AGENT_PREVIEW_UPDATES_REQUIRED');
  await reason(await assign('2.0.0'), 400, 'HOST_AGENT_STABLE_UPDATES_REQUIRED');
  expect(await waves.count()).toBe(previousWaves);
  expect(await (await policy(previewCredential)).json()).toEqual(originalPolicy);
  expect(await (await policy(stableCredential)).json()).toEqual({ data: { update: null } });

  expect((await beat(stableCredential, true)).status).toBe(200);
  const applied = await assign(rc);
  expect(applied.status).toBe(200);
  expect(await applied.json()).toMatchObject({ data: { serverIds: [preview, stable] } });
  expect(await waves.count()).toBe(previousWaves + 1);
  expect(await (await policy(previewCredential)).json()).toMatchObject({ data: { update: { version: rc } } });
  expect(await (await policy(stableCredential)).json()).toMatchObject({ data: { update: { version: rc } } });
  expect(await (await policy(otherCredential)).json()).toEqual({ data: { update: null } });
});

test('fleet confirmation freezes the bindings and protects manually managed hosts', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const fixed = await createServer(admin, 'Fleet manual');
  const next = await createServer(admin, 'Fleet eligible');
  const later = await createServer(admin, 'Fleet new');
  const bind = async (id: string) => enroll(request, (await createInvite(admin, id)).token);
  const manual = await bind(fixed);
  const eligible = await bind(next);
  const policy = async (credential: string) => (await request('/hostAgents/v1/policy', deviceRequest(undefined, credential))).json();
  expect((await admin.fetch(`${path(fixed)}/update`, browserRequest({ version: '1.2.0' }, 'PUT'))).status).toBe(200);
  const preview = await admin.fetch('/hostAgents/fleetWave?channel=stable');
  const rows = z.object({ data: z.array(z.object({ serverId: z.string(), bindingId: z.string(), status: z.string() })) }).parse(await preview.json()).data;
  expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({ serverId: fixed, status: 'manual' }), expect.objectContaining({ serverId: next, status: 'eligible' })]));
  expect(rows.some((row) => row.serverId === later)).toBe(false);
  const newcomer = await bind(later);
  const members = rows.filter(({ status }) => status === 'eligible').map(({ serverId, bindingId }) => ({ serverId, bindingId }));
  const published = await admin.fetch('/hostAgents/fleetWave', browserRequest({ members, version: '1.3.0' }));
  expect(published.status).toBe(200);
  expect(await policy(manual)).toMatchObject({ data: { update: { version: '1.2.0' } } });
  expect(await policy(eligible)).toMatchObject({ data: { update: { version: '1.3.0' } } });
  expect(await policy(newcomer)).toEqual({ data: { update: null } });
  const forbidden = rows.filter(({ serverId }) => serverId === fixed).map(({ serverId, bindingId }) => ({ serverId, bindingId }));
  await reason(await admin.fetch('/hostAgents/fleetWave', browserRequest({ members: forbidden, version: '1.4.0' })), 409, 'HOST_AGENT_STATE_CHANGED');
  expect((await admin.fetch(`${path(fixed)}/update`, browserRequest({ follow: true }, 'PUT'))).status).toBe(200);
  expect(await policy(manual)).toEqual({ data: { update: null } });
});

test('a global heartbeat revision applies only to inheriting and newly bound hosts', async ({ testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const inherited = await createServer(admin, 'Default heartbeat');
  const overridden = await createServer(admin, 'Override heartbeat');
  const bind = async (id: string) => enroll(request, (await createInvite(admin, id)).token);
  const a = await bind(inherited);
  const b = await bind(overridden);
  expect((await admin.fetch(`${path(overridden)}/config`, browserRequest({ intervalSeconds: 45, expectedRevision: 0 }, 'PUT'))).status).toBe(200);
  expect((await request('/hostAgents/defaults', { method: 'GET' })).status).toBe(401);
  const defaults = await (await admin.fetch('/hostAgents/defaults')).json() as { data: { revision: number; hostRetention: unknown; checkRetention: unknown } };
  const { revision, ...tiers } = defaults.data;
  expect((await admin.fetch('/hostAgents/defaults', browserRequest({ ...tiers, heartbeatSeconds: 12, expectedRevision: revision }, 'PUT'))).status).toBe(200);
  const heart = async (credential: string, rev = 0, interval = 30) => request('/hostAgents/v1/heartbeat', deviceRequest(ping(rev, interval), credential));
  expect(await (await heart(a)).json()).toMatchObject({ data: { intervalSeconds: 12, revision: 1 } });
  expect(await (await heart(b)).json()).toMatchObject({ data: { intervalSeconds: 45, revision: 1 } });
  expect(await (await heart(await bind(await createServer(admin, 'New inherited host')))).json()).toMatchObject({ data: { intervalSeconds: 12, revision: 1 } });
  expect((await heart(a, 1, 12)).status).toBe(200);
  expect(await (await admin.fetch(path(inherited))).json()).toMatchObject({ data: { config: { intervalSeconds: null, defaultIntervalSeconds: 12, effectiveIntervalSeconds: 12, appliedRevision: 1 } } });
});
