import { randomUUID } from 'node:crypto';
import { userAdministrationServiceToken } from '@nocobase/app-plugin-authentication';
import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { notificationServiceToken } from '@nocobase/app-plugin-notification/server';
import { createAppTest } from '@nocobase/app-testing/server';
import { selection } from '@nocobase/authorization/core';
import { databaseManagerToken, type DatabaseManager } from '@nocobase/db';
import { expect, vi } from 'vitest';
import { submitMonitoringAlerts } from '../../server/providers/host-agent-monitor-alert-notification.js';
import { scanMonitoringAlerts } from '../../server/providers/host-agent-monitor-alerts.js';
import { createStandaloneServer } from '../../server/standalone.js';
import type { MonitoringLive } from '../../server/routes/host-agent-monitoring-schemas.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  connections: ['main'],
  config: { app: { publicOrigin: 'http://localhost' }, auth: { secret: 'test-host-monitoring-alerts-inbox' } },
});
const probe = 'https://www.nocobase.com/';
const tracked = 'worker-private-name';
const inbox = '/notificationInApp/messages';
const serverPath = (id: string) => `/hostAgents/${id}`;
const policyPath = (id: string) => `${serverPath(id)}/monitoring`;
const request = (data: unknown, method = 'POST') => ({
  method, body: JSON.stringify(data), headers: {
    origin: 'http://localhost', 'content-type': 'application/json', 'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  },
});
const heartbeat = { version: '1.0.0', os: 'linux', arch: 'amd64', build: 'standard', appliedRevision: 0, intervalSeconds: 30 };
const deviceRequest = (data: unknown, credential?: string) => ({
  method: 'POST', body: JSON.stringify(data), headers: {
    'content-type': 'application/json', ...(credential && { Authorization: `Bearer ${credential}` }),
  },
});

async function createServer(admin: TestSession, name: string, assignee?: string) {
  const response = await admin.fetch('/inventory/servers', request({ values: { name, ...(assignee && { assignee }) } }));
  expect(response.status).toBe(201);
  return (await response.json()).data.id as string;
}

async function bind(admin: TestSession, send: (path: string, init: RequestInit) => Promise<Response>, serverId: string, os = 'linux') {
  const beat = { ...heartbeat, os, build: os === 'windows' ? 'compat' : 'standard' };
  const invite = await admin.fetch(`${serverPath(serverId)}/invite`, request({}));
  expect(invite.status).toBe(200);
  const { data: { token } } = await invite.json();
  const response = await send('/hostAgents/v1/enroll', deviceRequest({ token }));
  expect(response.status).toBe(200);
  const { data: { credential } } = await response.json();
  // 接收首次心跳后才允许配置该设备的监控策略。
  expect((await send('/hostAgents/v1/heartbeat', deviceRequest(beat, credential))).status).toBe(200);
  return {
    ping: async () => {
      expect((await send('/hostAgents/v1/heartbeat', deviceRequest(beat, credential))).status).toBe(200);
    },
    report: async (live: MonitoringLive) => {
      expect((await send('/hostAgents/v1/monitoring', deviceRequest({ id: randomUUID(), samples: [], live }, credential))).status).toBe(200);
    },
  };
}

async function seedLegacy(db: DatabaseManager, serverId: string, probeUrls = [probe], notify = false) {
  await db.repository('infraHostMonitorPolicies').createOne({ values: {
    serverId, revision: 0, processNames: [tracked], probeUrls, thresholds: { cpu: null, memory: null, disk: null }, notify,
  } });
}

async function configure(admin: TestSession, id: string, expectedRevision: number, notify = false, cpu: number | null = 70) {
  const response = await admin.fetch(policyPath(id), request({
    expectedRevision, thresholds: { cpu, memory: null, disk: null }, notify,
  }, 'PUT'));
  expect(response.status).toBe(200);
}

function observation(at: number, state: 'bad' | 'good' | 'unknown', revision = 1): MonitoringLive {
  return {
    at, revision,
    resources: { cpuPercent: state === 'good' ? 20 : state === 'bad' ? 70 : null, memoryPercent: null, rootDiskPercent: null },
    processes: {
      complete: state !== 'unknown', cpu: [], memory: [],
      tracked: state === 'unknown' ? [] : [{ name: tracked, state: state === 'good' ? 'running' : 'stopped' }],
    },
    probes: [{ url: probe, status: state === 'good' ? 204 : state === 'bad' ? 302 : null, durationMs: state === 'unknown' ? null : 25,
      error: state === 'unknown' ? 'blocked' : null }],
  };
}

async function events(session: TestSession, id: string) {
  const response = await session.fetch(policyPath(id));
  expect(response.status).toBe(200);
  const { data } = await response.json();
  return (data.events as { key: string; state: 'fault' | 'recovered' }[]).map(({ key, state }) => `${key}:${state}`).sort();
}

const expectedEvents = (state: string) => [`cpu:${state}`, `probe:${probe}:${state}`, `process:${tracked}:${state}`];

test('requires three contiguous observations on each side; unknown, staleness and policy changes break pending counts', async ({ app, testApp, request: send }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const server = await createServer(admin, 'Monitoring observations');
  const agent = await bind(admin, send, server);
  const db = app.container.resolve(databaseManagerToken);
  await seedLegacy(db, server);
  await configure(admin, server, 0);
  const base = Date.now();
  async function emit(offset: number, state: 'bad' | 'good' | 'unknown', revision = 1) {
    const at = base + offset;
    vi.setSystemTime(at);
    await agent.ping();
    await agent.report(observation(at, state, revision));
  }
  try {
    await emit(0, 'bad');
    await emit(60_000, 'bad');
    await emit(120_000, 'unknown');
    await emit(180_000, 'bad');
    await emit(240_000, 'bad');
    expect(await events(admin, server)).toEqual([]);
    await emit(300_000, 'bad');
    expect(await events(admin, server)).toEqual(expectedEvents('fault'));
    await emit(360_000, 'good');
    await emit(420_000, 'good');
    await emit(480_000, 'unknown');
    await emit(540_000, 'good');
    await emit(600_000, 'good');
    vi.setSystemTime(base + 780_000);
    await agent.ping();
    await scanMonitoringAlerts(db, base + 780_000);
    await agent.report(observation(base + 780_000, 'good'));
    expect(await events(admin, server)).toEqual(expectedEvents('fault'));
    await emit(840_000, 'good');
    await configure(admin, server, 1, false, 75);
    await emit(900_000, 'good', 2);
    await emit(960_000, 'good', 2);
    expect(await events(admin, server)).toEqual(expectedEvents('fault'));
    await emit(1_020_000, 'good', 2);
    expect(await events(admin, server)).toEqual([...expectedEvents('fault'), ...expectedEvents('recovered')].sort());
  } finally {
    vi.setSystemTime(base);
    vi.useRealTimers();
  }
});

test('a missing minute breaks an alert streak even while the prior reading is fresh enough to display', async ({ app, testApp, request: send }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const server = await createServer(admin, 'Missing monitor minute');
  const agent = await bind(admin, send, server);
  await seedLegacy(app.container.resolve(databaseManagerToken), server);
  await configure(admin, server, 0);
  const base = Date.now();
  try {
    for (const offset of [0, 60_000, 180_000, 240_000, 300_000]) {
      vi.setSystemTime(base + offset);
      await agent.ping();
      await agent.report(observation(base + offset, 'bad'));
      expect(await events(admin, server)).toEqual(offset === 300_000 ? expectedEvents('fault') : []);
    }
  } finally {
    vi.setSystemTime(base);
    vi.useRealTimers();
  }
});

for (const os of ['linux', 'windows']) test(`uses the confirmed ${os} heartbeat interval after monitoring and recovers on timely heartbeats`, async ({ app, testApp, request: send }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const server = await createServer(admin, 'Offline observation');
  const neverReported = await createServer(admin, 'Never reported monitoring');
  const agent = await bind(admin, send, server, os);
  const legacyAgent = await bind(admin, send, neverReported, os);
  const db = app.container.resolve(databaseManagerToken);
  const base = Date.now();
  try {
    vi.setSystemTime(base);
    await agent.ping();
    await legacyAgent.ping();
    await agent.report(observation(base, 'good', 0));
    await scanMonitoringAlerts(db, base + 89_999);
    expect(await events(admin, server)).toEqual([]);
    vi.setSystemTime(base + 90_000);
    await scanMonitoringAlerts(db, base + 90_000);
    await scanMonitoringAlerts(db, base + 95_000);
    expect(await events(admin, server)).toEqual(['offline:fault']);
    expect(await events(admin, neverReported)).toEqual([]);
    vi.setSystemTime(base + 100_000);
    await agent.ping();
    await agent.ping(); // Same server receipt millisecond cannot count twice.
    await scanMonitoringAlerts(db, base + 101_000);
    vi.setSystemTime(base + 130_000);
    await agent.ping();
    expect(await events(admin, server)).toEqual(['offline:fault']);
    vi.setSystemTime(base + 160_000);
    await agent.ping();
    expect(await events(admin, server)).toEqual(['offline:fault', 'offline:recovered']);
    expect(await events(admin, neverReported)).toEqual([]);
    expect((await admin.fetch(`${serverPath(server)}/revoke`, request({}))).status).toBe(200);
    await scanMonitoringAlerts(db, base + 300_000);
    expect(await events(admin, server)).toEqual(['offline:fault', 'offline:recovered']);
  } finally {
    vi.setSystemTime(base);
    vi.useRealTimers();
  }
});

test('sends exactly one generic inbox message only for the active owner’s visible opted-in server', async ({ app, testApp, request: send }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const username = 'host_monitor_alert_owner';
  const secret = randomUUID();
  expect((await admin.fetch('/users', request({ username, name: username, email: `${username}@example.test`, password: secret }))).status).toBe(201);
  const owner = await signIn(testApp, { username, password: secret });
  const visible = await createServer(admin, 'Server name not present in inbox', owner.user.id);
  const hidden = await createServer(admin, 'Outside owner’s row scope', owner.user.id);
  const optedOut = await createServer(admin, 'Owner opted out', owner.user.id);
  const revoked = await createServer(admin, 'Revoked before native submission', owner.user.id);
  const authz = app.container.resolve(authorizationToken);
  const role = 'host-monitor-owner-by-record';
  await authz.permissionSets.create({ key: role, grants: [
    { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
    { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [
      { action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([visible, optedOut, revoked]) } } },
    ] },
  ] });
  await authz.permissionSets.assign({ permissionSet: role, subject: { type: 'user', id: owner.user.id } });
  expect((await owner.fetch(`/inventory/servers/${visible}`)).status).toBe(200);
  expect((await owner.fetch(`/inventory/servers/${hidden}`)).status).toBe(404);
  const db = app.container.resolve(databaseManagerToken);
  const notifications = app.container.resolve(notificationServiceToken);
  const users = app.container.resolve(userAdministrationServiceToken);
  const flush = () => submitMonitoringAlerts(db, authz, users, notifications);
  // Create the revoked event first and revoke it immediately, before reporting the other servers.
  for (const server of [revoked, visible, hidden, optedOut]) {
    const agent = await bind(admin, send, server);
    await seedLegacy(db, server, [], server !== optedOut);
    await agent.ping();
    const now = Date.now();
    for (let i = 0; i < 3; ++i) await agent.report({ ...observation(now + i, 'bad', 0), probes: [] });
    expect(await events(admin, server)).toEqual([`process:${tracked}:fault`]);
    if (server === revoked) expect((await admin.fetch(`${serverPath(revoked)}/revoke`, request({}))).status).toBe(200);
  }
  await flush();
  await vi.waitFor(async () => {
    const response = await owner.fetch(inbox);
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data).toHaveLength(1);
    expect(data[0]).toMatchObject({ category: 'host-monitoring', target: { type: 'route', path: `/servers/${visible}` } });
    const text = JSON.stringify(data);
    expect(text).not.toContain(tracked);
    expect(text).not.toContain('Server name not present in inbox');
  }, { timeout: 6_000 });
  await flush();
  expect((await (await owner.fetch(inbox)).json()).data).toHaveLength(1);
  expect((await (await admin.fetch(inbox)).json()).data).toEqual([]);
});
