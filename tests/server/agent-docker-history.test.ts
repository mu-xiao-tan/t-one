import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn, type TestSession } from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { databaseManagerToken } from '@nocobase/db';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { compactDockerHistory } from '../../server/providers/agent-docker-history.js';
import type { DockerContainer, DockerSnapshot } from '../../server/routes/agent-docker-schemas.js';
import { createStandaloneServer } from '../../server/standalone.js';

const test = createAppTest({
  createServer: createStandaloneServer, connections: ['main'],
  config: { app: { publicOrigin: 'http://localhost' }, auth: { secret: 'agent-docker-history-tests-local-only-secret' } },
});
const post = (body: unknown, credential?: string) => ({ method: 'POST',
  headers: { 'content-type': 'application/json', ...(credential ? { Authorization: `Bearer ${credential}` }
    : { origin: 'http://localhost', 'Idempotency-Key': `${Date.now()}.${randomUUID()}` }) }, body: JSON.stringify(body) });
type Send = (path: string, options: RequestInit) => Promise<Response>;
async function data<T>(response: Response, schema: z.ZodType<T>, status = 200) {
  expect(response.status).toBe(status);
  return z.object({ data: schema }).parse(await response.json()).data;
}
async function enroll(admin: TestSession, send: Send, serverId: string, os = 'linux') {
  const { token } = await data(await admin.fetch(`/hostAgents/${serverId}/invite`, post({})), z.object({ token: z.string() }));
  const { credential } = await data(await send('/hostAgents/v1/enroll', post({ token })), z.object({ credential: z.string() }));
  expect((await send('/hostAgents/v1/heartbeat', post({ version: '1.0.0', os, arch: 'amd64', build: 'standard', appliedRevision: 0, intervalSeconds: 30 }, credential))).status).toBe(200);
  return credential;
}
async function createServer(admin: TestSession, name: string) {
  return (await data(await admin.fetch('/inventory/servers', post({ values: { name } })), z.object({ id: z.uuid() }), 201)).id;
}
function container(id: string, overrides: Partial<DockerContainer> = {}): DockerContainer {
  return { target: id.repeat(64), containerId: id.repeat(64), name: 'demo-web-1', project: 'demo', service: 'web',
    status: 'running', health: 'healthy', image: 'example.test/web:stable', sourceId: `sha256:${'a'.repeat(64)}`,
    installedDigest: null, remoteDigest: null, eligibility: 'unmanaged', ...overrides };
}
function snapshot(...containers: DockerContainer[]): DockerSnapshot {
  return { availability: 'available', truncated: false, containers };
}
function trend(id: string, project = 'compose:demo', from?: number, to?: number) {
  return `/agentDocker/${id}/trend?${new URLSearchParams({ project,
    ...(from === undefined || to === undefined ? {} : { from: new Date(from).toISOString(), to: new Date(to).toISOString() }) })}`;
}
async function observe(send: Send, credential: string, observation?: DockerSnapshot) {
  expect((await send('/hostAgents/v1/dockerSync', post({ snapshot: observation }, credential))).status).toBe(200);
}
async function readTrend(admin: TestSession, url: string) {
  const response = await admin.fetch(url);
  expect(response.status).toBe(200);
  return response.json();
}
const metric = (value: number) => ({ avg: value, min: value, max: value, count: 1 });
const day = 86_400_000;

// 通过真实设备上报和浏览器读取验证项目身份、空档及权限边界。
test('records only known project counts, preserves gaps, and keeps container replacements within one active binding', async ({ request, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Docker history samples');
  const credential = await enroll(admin, request, id);
  const original = Date.now();
  const start = Math.ceil(original / 60_000) * 60_000;
  const time = (seconds: number) => vi.setSystemTime(start + seconds * 1_000);
  try {
    time(1);
    await observe(request, credential, snapshot(container('1', { health: 'unhealthy' }),
      container('2', { name: 'demo-db-1', service: 'db', status: 'paused', health: 'none' }),
      container('3', { name: 'demo', project: null, service: null, status: 'exited', health: 'none' }),
      container('9', { name: 'Demo', project: null, service: null })));
    time(31);
    await observe(request, credential, { ...snapshot(), availability: 'unavailable' });
    time(61);
    await observe(request, credential, { ...snapshot(container('4', { status: 'exited' })), truncated: true });
    time(91);
    await observe(request, credential, snapshot());
    time(121);
    await observe(request, credential); // 无快照的能力协商不产生样本。
    expect(await (await admin.fetch(`/agentDocker/${id}`)).json()).toMatchObject({ data: {
      containers: [], historicalProjects: ['compose:demo', 'container:Demo', 'container:demo'],
    } });
    time(151);
    await observe(request, credential, snapshot(container('5', { health: 'unknown' })));
    time(181);
    await observe(request, credential, snapshot(container('6', { status: 'unknown', health: 'healthy' })));
    time(211);
    expect(await readTrend(admin, trend(id, 'compose:demo', start, start + 210_000))).toEqual({ data: {
      windowStart: start, windowEnd: start + 210_000, points: [
        { at: start, spanSeconds: 30, running: metric(1), stopped: metric(1), unhealthy: metric(1) },
        { at: start + 150_000, spanSeconds: 30, running: metric(1), stopped: metric(0), unhealthy: null },
        { at: start + 180_000, spanSeconds: 30, running: null, stopped: null, unhealthy: metric(0) },
      ],
    } });
    expect(await readTrend(admin, trend(id, 'container:demo', start, start + 210_000))).toMatchObject({ data: { points: [
      { at: start, running: metric(0), stopped: metric(1), unhealthy: metric(0) },
    ] } });
    expect(await readTrend(admin, trend(id, 'container:Demo', start, start + 210_000))).toMatchObject({ data: { points: [
      { at: start, running: metric(1), stopped: metric(0), unhealthy: metric(0) },
    ] } });
    expect(await readTrend(admin, trend(id, 'compose:demo', start + 2_000, start + 151_000))).toMatchObject({ data: { points: [] } });
    expect((await admin.fetch(`/agentDocker/${id}/trend?project=demo`)).status).toBe(400);
    expect((await admin.fetch(`${trend(id)}&days=1&hours=1`)).status).toBe(400);
    expect((await admin.fetch(trend(id, 'compose:demo', start + 60_000, start))).status).toBe(400);
    const hours = await readTrend(admin, `${trend(id)}&hours=1`);
    expect(hours).toMatchObject({ data: { windowStart: start + 211_000 - 3_600_000, windowEnd: start + 211_000 } });

    expect((await admin.fetch(`/hostAgents/${id}/revoke`, post({}))).status).toBe(200);
    expect(await readTrend(admin, trend(id))).toMatchObject({ data: { points: [] } });
    const replacement = await enroll(admin, request, id);
    expect((await request('/hostAgents/v1/dockerSync', post({ snapshot: snapshot(container('7')) }, credential))).status).toBe(401);
    expect(await readTrend(admin, trend(id))).toMatchObject({ data: { points: [] } });
    await observe(request, replacement, snapshot(container('8', { status: 'exited', health: 'none' })));
    time(212);
    expect(await readTrend(admin, trend(id))).toMatchObject({ data: { points: [
      { running: metric(0), stopped: metric(1), unhealthy: metric(0) },
    ] } });
    expect(await (await admin.fetch(`/agentDocker/${id}`)).json()).toMatchObject({ data: { historicalProjects: ['compose:demo'] } });
  } finally {
    vi.useRealTimers();
  }
});

test('rolls known samples into minute, hour, and day buckets with weighted counts and expires old history', async ({ request, testApp, app }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'Docker history retention');
  const credential = await enroll(admin, request, id);
  const db = app.container.resolve(databaseManagerToken);
  const original = Date.now();
  const start = Math.ceil(original / day) * day;
  const time = (offset: number) => vi.setSystemTime(start + offset);
  try {
    time(1_000);
    await observe(request, credential, snapshot(container('1')));
    time(31_000);
    await observe(request, credential, snapshot(container('2', { status: 'exited', health: 'none' })));
    time(61_000);
    await observe(request, credential, snapshot(container('3', { health: 'unknown' })));
    time(day + 120_000);
    await compactDockerHistory(db, Date.now());
    const minuteViewer = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect(await readTrend(minuteViewer, trend(id, 'compose:demo', start + 50_000, start + 70_000))).toEqual({ data: {
      windowStart: start + 50_000, windowEnd: start + 70_000, points: [
        { at: start, spanSeconds: 60, running: { avg: 0.5, min: 0, max: 1, count: 2 }, stopped: { avg: 0.5, min: 0, max: 1, count: 2 },
          unhealthy: { avg: 0, min: 0, max: 0, count: 2 } },
        { at: start + 60_000, spanSeconds: 60, running: metric(1), stopped: metric(0), unhealthy: null },
      ],
    } });
    time(7 * day + 3_600_000);
    await compactDockerHistory(db, Date.now());
    const aggregates = { running: { avg: 2 / 3, min: 0, max: 1, count: 3 }, stopped: { avg: 1 / 3, min: 0, max: 1, count: 3 },
      unhealthy: { avg: 0, min: 0, max: 0, count: 2 } };
    const hourViewer = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect(await readTrend(hourViewer, trend(id, 'compose:demo', start, start + 3_600_000))).toEqual({ data: {
      windowStart: start, windowEnd: start + 3_600_000, points: [{ at: start, spanSeconds: 3_600, ...aggregates }],
    } });
    time(31 * day);
    await compactDockerHistory(db, Date.now());
    await compactDockerHistory(db, Date.now());
    const dayViewer = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect(await readTrend(dayViewer, `${trend(id)}&days=365`)).toEqual({ data: {
      windowStart: start - 334 * day, windowEnd: start + 31 * day, points: [{ at: start, spanSeconds: 86_400, ...aggregates }],
    } });
    time(366 * day);
    const expirationViewer = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
    expect(await readTrend(expirationViewer, trend(id, 'compose:demo', start, start + day))).toMatchObject({ data: { points: [] } });
    await compactDockerHistory(db, Date.now());
    expect(await db.query().selectFrom('infraAgentDockerHistory').exists()).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

test('requires scoped server view without Docker update permission and rejects unsupported snapshots', async ({ request, testApp, app }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createServer(admin, 'In-scope Docker history');
  const credential = await enroll(admin, request, id);
  const hidden = await createServer(admin, 'Out-of-scope Docker history');
  const hiddenCredential = await enroll(admin, request, hidden);
  const unsupported = await createServer(admin, 'Unsupported Docker history');
  const unsupportedCredential = await enroll(admin, request, unsupported, 'windows');
  await observe(request, credential, snapshot(container('1')));
  await observe(request, hiddenCredential, snapshot(container('2')));
  await observe(request, unsupportedCredential, snapshot(container('3')));
  expect((await request(trend(id))).status).toBe(401);
  const { permissionSets } = app.container.resolve(authorizationToken);
  await permissionSets.create({ key: 'docker-history-viewer', grants: [
    { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
    { resource: { type: 'page', id: 'infraBook.hostAgents' }, actions: [{ action: 'access' }] },
    { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [{ action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([id]) } } }] },
  ] });
  const username = 'docker_history_viewer';
  const secret = randomUUID();
  expect((await admin.fetch('/users', post({ username, email: 'docker-history-viewer@example.test', name: 'Docker history viewer',
    password: secret, roleScopes: { app: ['docker-history-viewer'] } }))).status).toBe(201);
  const viewer = await signIn(testApp, { username, password: secret });
  const response = await viewer.fetch(trend(id));
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toMatchObject({ data: { points: [{ running: metric(1) }] } });
  expect((await viewer.fetch(trend(hidden))).status).toBe(404);
  expect(await readTrend(admin, trend(unsupported))).toMatchObject({ data: { points: [] } });
});
