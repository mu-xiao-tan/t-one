import { randomUUID } from 'node:crypto';
import { DEFAULT_ADMIN_CREDENTIALS, signIn } from '@nocobase/app-plugin-authentication/testing';
import { createAppTest } from '@nocobase/app-testing/server';
import { databaseManagerToken } from '@nocobase/db';
import { expect } from 'vitest';
import { compactMonitoring } from '../../server/providers/host-agent-monitor-history.js';
import { createStandaloneServer } from '../../server/standalone.js';
import { defaultMonitoringPolicy } from '../../server/routes/host-agent-monitoring-schemas.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  connections: ['main'],
  config: { app: { publicOrigin: 'http://localhost' }, auth: { secret: 'isolated-seconds-monitoring-app-test' } },
});
const day = 86_400_000;
const browser = (body: unknown, method = 'POST') => ({
  method, headers: { origin: 'http://localhost', 'content-type': 'application/json', 'Idempotency-Key': `${Date.now()}.${randomUUID()}` },
  body: JSON.stringify(body),
});
const device = (body: unknown, credential?: string) => ({
  method: 'POST', headers: { 'content-type': 'application/json', ...(credential && { Authorization: `Bearer ${credential}` }) },
  body: JSON.stringify(body),
});
const ping = { appliedRevision: 0, intervalSeconds: 30, version: '1.0.0', os: 'linux', arch: 'amd64', build: 'standard' };

test('negotiates seconds, keeps legacy history native, and compacts measured values without duplicates or false zeros', async ({ app, testApp, request }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const created = await admin.fetch('/inventory/servers', browser({ values: { name: 'Measured host' } }));
  expect(created.status).toBe(201);
  const { data: { id } } = await created.json();
  const path = `/hostAgents/${id}`;
  const invite = await admin.fetch(`${path}/invite`, browser({}));
  expect(invite.status).toBe(200);
  const { data: { token } } = await invite.json();
  const enrolled = await request('/hostAgents/v1/enroll', device({ token }));
  expect(enrolled.status).toBe(200);
  const { data: { credential } } = await enrolled.json();
  const send = (body: unknown) => request('/hostAgents/v1/monitoring', device(body, credential));
  const heartbeat = (body: unknown) => request('/hostAgents/v1/heartbeat', device(body, credential));
  const first = await heartbeat(ping);
  expect(first.status).toBe(200);
  const initial = await first.json();
  expect(initial.data.acceptsMonitoringSeconds).toBe(true);
  expect(initial.data.monitoring).not.toHaveProperty('sampleIntervalSeconds');

  const now = Date.now();
  const at = Math.floor((now - 3_600_000) / 3_600_000) * 3_600_000;
  const name = 'named-worker';
  const sample = { at, spanSeconds: 10, cpuPercent: 0, memoryPercent: null, rootDiskPercent: null, processCount: 35,
    processResources: [{ name, cpuPercent: null, rssBytes: 1_024 }, { name: 'not-opted-in', cpuPercent: 42, rssBytes: 2 }] };
  const batch = { id: randomUUID(), format: 'seconds', samples: [sample,
    { ...sample, at: at + 10_000, cpuPercent: 20, processCount: null, processResources: [{ name, cpuPercent: 30, rssBytes: 2_048 }] },
    { ...sample, at: at + 60_000, cpuPercent: 100, processCount: 37, processResources: [{ name, cpuPercent: null, rssBytes: null }] },
    { ...sample, at: at + 70_000, cpuPercent: null, processCount: null, processResources: [] },
  ] };
  const rejected = await send(batch);
  expect(await rejected.json()).toMatchObject({ error: { reason: 'HOST_AGENT_MONITORING_SECONDS_UNAVAILABLE' } });
  const { revision: expectedRevision, thresholds, notify } = defaultMonitoringPolicy;
  const config = { expectedRevision, thresholds, notify, trackedResources: [name] };
  expect((await admin.fetch(`${path}/monitoring`, browser(config, 'PUT'))).status).toBe(200);
  const agreed = await heartbeat({ ...ping, monitoringSeconds: true });
  expect(agreed.status).toBe(200);
  expect(await agreed.json()).toMatchObject({ data: { monitoring: { sampleIntervalSeconds: 10, trackedResources: [name] } } });
  const legacy = { at: at - 600_000, cpuPercent: 77, memoryPercent: null, rootDiskPercent: null };
  expect((await send({ id: randomUUID(), samples: [{ ...legacy, at: at - 10_000 }] })).status).toBe(400);
  expect((await send({ id: randomUUID(), samples: [legacy] })).status).toBe(200);
  expect((await send(batch)).status).toBe(200);
  expect((await send(batch)).status).toBe(200);
  expect((await send({ ...batch, id: randomUUID() })).status).toBe(200);

  const read = async (days: number, telemetry: string) => {
    const response = await admin.fetch(`${path}/monitoring?days=${days}&telemetry=${encodeURIComponent(telemetry)}`);
    expect(response.status).toBe(200);
    return (await response.json()).data;
  };
  const catalog = (await read(1, 'catalog')).telemetryHistory.choices;
  expect(catalog).toEqual(expect.arrayContaining([{ key: 'processCount', name: 'processCount' }, { key: expect.stringMatching(/^process:[a-f0-9]{16}$/), name }]));
  expect(catalog.map((choice: { name: string }) => choice.name)).not.toContain('not-opted-in');
  const key = catalog.find((choice: { name: string }) => choice.name === name).key as string;
  const metric = (avg: number, min = avg, max = avg, count = 1) => ({ avg, min, max, count });
  const oneDay = await read(1, key);
  expect(oneDay.historical).toMatchObject([
    { at: legacy.at, spanSeconds: 60, cpu: metric(77), memory: null },
    { at, spanSeconds: 10, cpu: metric(0), memory: null },
    { at: at + 10_000, spanSeconds: 10, cpu: metric(20), memory: null },
    { at: at + 60_000, spanSeconds: 10, cpu: metric(100), memory: null },
  ]);
  expect(oneDay.telemetryHistory).toMatchObject({ choices: [{ key, name }], points: [
    { at, spanSeconds: 10, metrics: [null, metric(1_024), null, null, null, null] },
    { at: at + 10_000, spanSeconds: 10, metrics: [metric(30), metric(2_048), null, null, null, null] },
  ] });
  expect((await read(1, 'processCount')).telemetryHistory.points).toMatchObject([
    { at, metrics: [metric(35), null, null, null, null, null] },
    { at: at + 60_000, metrics: [metric(37), null, null, null, null, null] },
  ]);

  const from = at + 1_000;
  const to = at + 59_000;
  const bounds = new URLSearchParams({ from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  const custom = await admin.fetch(`${path}/monitoring?${bounds}&telemetry=processCount`);
  expect(custom.status).toBe(200);
  const { data: selected } = await custom.json();
  expect(selected).toMatchObject({ windowStart: from, windowEnd: to, historical: [
    { at: at + 10_000, spanSeconds: 10, cpu: metric(20), memory: null },
  ], telemetryHistory: { points: [] } });
  const hour = await admin.fetch(`${path}/monitoring?hours=1`);
  expect(hour.status).toBe(200);
  const { data: lastHour } = await hour.json();
  expect(lastHour.windowEnd - lastHour.windowStart).toBe(3_600_000);
  expect(lastHour.historical.every((row: { at: number }) => row.at > at)).toBe(true);
  expect((await admin.fetch(`${path}/monitoring?${bounds}&hours=1`)).status).toBe(400);
  expect((await admin.fetch(`${path}/monitoring?from=${new Date(from).toISOString()}`)).status).toBe(400);

  const db = app.container.resolve(databaseManagerToken);
  await compactMonitoring(db, now + 2 * day);
  expect((await read(7, key)).historical).toMatchObject([
    { at: legacy.at, spanSeconds: 600, cpu: metric(77), memory: null },
    { at, spanSeconds: 60, cpu: metric(10, 0, 20, 2), memory: null },
    { at: at + 60_000, spanSeconds: 60, cpu: metric(100), memory: null },
  ]);
  // Replay after the physical raw rows have been deleted must not reopen the sealed range.
  expect((await send({ ...batch, id: randomUUID() })).status).toBe(200);
  await compactMonitoring(db, now + 9 * day);
  await compactMonitoring(db, now + 9 * day);
  expect((await read(30, key)).historical).toMatchObject([
    { at: legacy.at, spanSeconds: 600, cpu: metric(77), memory: null },
    { at, spanSeconds: 3_600, cpu: metric(40, 0, 100, 3), memory: null },
  ]);
  await compactMonitoring(db, now + 32 * day);
  const year = await read(365, key);
  const startOfDay = Math.floor(at / day) * day;
  expect(year.historical).toMatchObject([{ at: startOfDay, spanSeconds: 86_400, cpu: metric(40, 0, 100, 3), memory: null }]);
  expect(year.telemetryHistory.points).toMatchObject([{ at: startOfDay, spanSeconds: 86_400,
    metrics: [metric(30), metric(1_536, 1_024, 2_048, 2), null, null, null, null] }]);
  const compactedChoices = await admin.fetch(`${path}/monitoring?${bounds}&telemetry=catalog`);
  expect(await compactedChoices.json()).toMatchObject({ data: { telemetryHistory: { choices: expect.arrayContaining([{ key, name }]) } } });
  const compactedRange = await admin.fetch(`${path}/monitoring?${bounds}&telemetry=${encodeURIComponent(key)}`);
  expect(await compactedRange.json()).toMatchObject({ data: { historical: [
    { at: startOfDay, spanSeconds: 86_400, cpu: metric(40, 0, 100, 3) },
  ] } });
  await compactMonitoring(db, now + 367 * day);
  expect((await read(365, key)).historical).toEqual([]);
});
