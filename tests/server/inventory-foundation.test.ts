import { randomUUID } from 'node:crypto';
import ExcelJS from 'exceljs';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { databaseManagerToken } from '@nocobase/db';
import { expect } from 'vitest';
import { z } from 'zod';
import { createStandaloneServer } from '../../server/standalone.js';
import type { InventoryKind } from '../../shared/inventory.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  connections: ['main'],
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-scope-inventory-workbook-no-production' },
  },
});

function json(body: unknown, method = 'POST', key = `${Date.now()}.${randomUUID()}`) {
  return {
    method,
    headers: {
      origin: 'http://localhost',
      'content-type': 'application/json',
      'Idempotency-Key': key,
    },
    body: JSON.stringify(body),
  };
}

async function createRecord(session: TestSession, kind: InventoryKind, values: Record<string, unknown>) {
  const response = await session.fetch(`/inventory/${kind}`, json({ values }));
  expect(response.status).toBe(201);
  return z.object({ data: z.object({ id: z.string() }) }).parse(await response.json()).data.id;
}

const listSchema = z.object({ data: z.array(z.looseObject({ id: z.string() })), meta: z.object({ total: z.number() }) });

async function expectMatchingRows(session: TestSession, kind: InventoryKind, query: string, ids: string[], titles: string[]) {
  const path = `/inventory/${kind}`;
  const list = await session.fetch(`${path}?${query}`);
  expect(list.status).toBe(200);
  const { data, meta } = listSchema.parse(await list.json());
  expect(meta.total).toBe(ids.length);
  expect(data.map(({ id }) => id)).toEqual(ids);

  const exported = await session.fetch(`${path}/workbook/export?${query}`);
  expect(exported.status).toBe(200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await exported.arrayBuffer());
  const sheet = workbook.worksheets[0];
  const rows: string[] = [];
  const recordIds: unknown[] = [];
  const idColumn = sheet.getRow(1).cellCount;
  expect(sheet.getCell(1, idColumn).value).toBe('id');
  sheet.eachRow((row, index) => {
    if (index > 1) {
      rows.push(row.getCell(1).text);
      recordIds.push(row.getCell(idColumn).value);
    }
  });
  expect(rows).toEqual(titles);
  expect(recordIds).toEqual(ids);
}

test('keeps related ledgers consistent through edit, batch, and renewal', async ({ testApp, request }) => {
  expect((await request('/inventory/providers')).status).toBe(401);
  expect((await request('/inventory/providers/workbook/export?title=Cedar')).status).toBe(401);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const create = createRecord.bind(undefined, admin);
  const provider = await create('providers', { name: 'Cedar Transit', consoleUrl: 'https://console.example.test' });
  const server = await create('servers', {
    name: 'Cedar Edge', provider, publicIps: ['192.0.2.30'],
    expiresAt: '2028-02-29', price: 0, enabled: true,
  });
  const domain = await create('domains', { domain: 'cedar.example.test', registrar: provider, servers: [server] });
  const deployment = await create('deployments', { subdomain: 'gateway', domain, server });
  const docker = await create('dockers', { name: 'gateway', image: 'example/gateway:3', server, deployments: [deployment] });
  expect(await (await admin.fetch(`/inventory/servers/${server}`)).json()).toMatchObject({ data: { provider, domains: [domain], price: 0 } });
  expect(await (await admin.fetch(`/inventory/dockers/${docker}`)).json()).toMatchObject({ data: { server, deployments: [deployment] } });

  const password = randomUUID();
  const account = await admin.fetch('/users', json({
    username: 'inventoryordinary', name: 'Ordinary inventory user',
    email: 'inventoryordinary@example.test', password, roleScopes: { app: ['member'] },
  }));
  expect(account.status).toBe(201);
  const ordinary = await signIn(testApp, { username: 'inventoryordinary', password });
  expect((await ordinary.fetch(`/inventory/domains/${domain}`)).status).toBe(403);
  expect((await ordinary.fetch('/inventory/providers?title=Cedar')).status).toBe(403);
  expect((await ordinary.fetch('/inventory/providers/workbook/export?title=Cedar')).status).toBe(403);
  expect((await ordinary.fetch('/inventory/servers/batch', json({ ids: [server], values: { notes: 'Forbidden' } }))).status).toBe(403);

  const invalid = await admin.fetch('/inventory/servers/batch', json({ ids: [server, randomUUID()], values: { notes: 'Do not partially write' } }));
  expect(invalid.ok).toBe(false);
  expect(await (await admin.fetch(`/inventory/servers/${server}`)).json()).not.toMatchObject({ data: { notes: 'Do not partially write' } });
  const writeNotes = json({ ids: [server], values: { notes: 'Manual inventory' } });
  expect(await (await admin.fetch('/inventory/servers/batch', writeNotes)).json()).toMatchObject({ data: { count: 1 } });
  expect(await (await admin.fetch(`/inventory/servers/${server}`)).json()).toMatchObject({ data: { notes: 'Manual inventory', provider, expiresAt: '2028-02-29' } });

  const renew = `/inventory/servers/${server}/renew`;
  expect(await (await admin.fetch(renew, json({ expectedExpiresAt: '2028-02-29', years: 1 }))).json()).toMatchObject({ data: { expiresAt: '2029-02-28' } });
  expect((await admin.fetch(renew, json({ expectedExpiresAt: '2028-02-29', years: 1 }))).status).toBe(409);
  const maintenance = `/inventory/servers/${server}/maintenance`;
  const work = { performedAt: '2028-01-12', summary: 'Replaced a fan', notes: null, result: 'success' };
  expect((await request(maintenance)).status).toBe(401);
  expect((await request(maintenance, json(work))).status).toBe(401);
  expect((await ordinary.fetch(maintenance)).status).toBe(403);
  expect((await ordinary.fetch(maintenance, json(work))).status).toBe(403);
  expect((await admin.fetch(`${maintenance}?page=0`)).status).toBe(400);
  expect((await admin.fetch(`${maintenance}?pageSize=101`)).status).toBe(400);
  expect((await admin.fetch(maintenance, json({ ...work, result: null }))).status).toBe(400);
  expect((await admin.fetch(maintenance, json({ ...work, performedAt: '2028-02-30' }))).status).toBe(400);
  expect((await admin.fetch(maintenance, json({ ...work, registrar: { name: 'Another user' }, registeredAt: '2001-01-01T00:00:00.000Z' }))).status).toBe(400);

  const write = json(work);
  const before = Date.now();
  const recorded = await admin.fetch(maintenance, write);
  expect(recorded.status).toBe(201);
  const resultSchema = z.object({ data: z.object({ id: z.string(), registeredAt: z.iso.datetime() }) });
  const body: unknown = await recorded.json();
  const { id: firstId, registeredAt } = resultSchema.parse(body).data;
  expect(Date.parse(registeredAt)).toBeGreaterThanOrEqual(before);
  expect(Date.parse(registeredAt)).toBeLessThanOrEqual(Date.now());
  expect(body).toEqual({ data: { ...work, id: firstId, registrar: { name: admin.user.name }, registeredAt } });
  const repeated = await admin.fetch(maintenance, write);
  expect(repeated.headers.get('Idempotency-Replayed')).toBe('true');
  expect(await repeated.json()).toEqual(body);

  const failed = { performedAt: '2028-01-10', summary: 'Firmware installation did not complete', notes: 'Check provider console', result: 'failure' };
  const uncertain = { performedAt: '2028-01-11', summary: 'Intermittent reboot', notes: null, result: 'uncertain' };
  for (const other of [failed, uncertain]) expect((await admin.fetch(maintenance, json(other))).status).toBe(201);
  const firstPage = await admin.fetch(`${maintenance}?page=1&pageSize=2`);
  expect(await firstPage.json()).toMatchObject({ data: [{ id: firstId, ...work }, uncertain], meta: { total: 3 } });
  const secondPage = await admin.fetch(`${maintenance}?page=2&pageSize=2`);
  expect(await secondPage.json()).toMatchObject({ data: [failed], meta: { total: 3 } });
  const lastPage = await admin.fetch(`${maintenance}?page=3&pageSize=2`);
  expect(await lastPage.json()).toEqual({ data: [], meta: { total: 3 } });
});

test('maintenance honors server row scope and never falls back to login identifiers', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const writable = await createRecord(admin, 'servers', { name: 'Writable server' });
  const readOnly = await createRecord(admin, 'servers', { name: 'View-only server' });
  const hidden = await createRecord(admin, 'servers', { name: 'Hidden server' });
  const role = 'scoped-server-maintenance';
  await app.container.resolve(authorizationToken).permissionSets.create({
    key: role,
    grants: [
      { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
      { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [
        { action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([writable, readOnly]) } } },
        { action: 'edit', policy: { type: 'composite', scopes: { servers: selection.records([writable, hidden]) } } },
      ] },
    ],
  });
  const username = 'maintenance_scoped';
  const password = randomUUID();
  expect((await admin.fetch('/users', json({
    username, name: username.toUpperCase(), email: `${username}@example.test`, password, roleScopes: { app: [role] },
  }))).status).toBe(201);
  const registrar = await signIn(testApp, { username, password });
  const endpoint = (id: string) => `/inventory/servers/${id}/maintenance`;
  const work = { performedAt: '2028-01-12', summary: 'Attempted update', notes: null, result: 'failure' };
  expect((await registrar.fetch(endpoint(hidden))).status).toBe(404);
  expect((await registrar.fetch(endpoint(hidden), json(work))).status).toBe(404);
  expect((await registrar.fetch(endpoint(readOnly), json(work))).status).toBe(404);
  expect(await (await registrar.fetch(endpoint(readOnly))).json()).toEqual({ data: [], meta: { total: 0 } });

  const saved = await registrar.fetch(endpoint(writable), json(work));
  expect(saved.status).toBe(201);
  const { data } = z.object({ data: z.strictObject({
    id: z.string(), performedAt: z.string(), summary: z.string(), notes: z.null(),
    result: z.literal('failure'), registrar: z.strictObject({ name: z.null() }), registeredAt: z.iso.datetime(),
  }) }).parse(await saved.json());
  expect(await (await registrar.fetch(endpoint(writable))).json()).toEqual({ data: [data], meta: { total: 1 } });
});

test('a maintainer can choose and save enabled service providers across the two ledgers', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const username = 'inventoryrelations';
  const password = randomUUID();
  expect((await admin.fetch('/users', json({
    username, name: username, email: `${username}@example.test`, password,
    roleScopes: { app: ['inventory-maintainer'] },
  }))).status).toBe(201);
  const maintainer = await signIn(testApp, { username, password });
  const create = createRecord.bind(undefined, maintainer);
  const id = await create('providers', { name: 'Picker active' });
  const disabled = await create('providers', { name: 'Picker disabled', enabled: false });
  for (const [kind, field] of [['servers', 'provider'], ['domains', 'registrar'], ['domains', 'dnsProvider']]) {
    const response = await maintainer.fetch(`/inventory/${kind}/choices/${field}?q=Picker`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: [{ id, label: 'Picker active' }], meta: { total: 1 } });
    const withDisabled = await maintainer.fetch(`/inventory/${kind}/choices/${field}?q=Picker&includeDisabled=true`);
    expect(withDisabled.status).toBe(200);
    expect(await withDisabled.json()).toEqual({ data: [
      { id, label: 'Picker active' }, { id: disabled, label: 'Picker disabled' },
    ], meta: { total: 2 } });
  }
  const server = await create('servers', { name: 'Picker server', provider: id });
  const domain = await create('domains', { domain: 'picker.example.test', registrar: id, dnsProvider: id });
  expect(await (await maintainer.fetch(`/inventory/servers/${server}`)).json()).toMatchObject({ data: { provider: id } });
  expect(await (await maintainer.fetch(`/inventory/domains/${domain}`)).json()).toMatchObject({ data: { registrar: id, dnsProvider: id } });
  const deactivated = await maintainer.fetch(`/inventory/providers/${id}`, json({ values: { enabled: false } }, 'PATCH'));
  expect(deactivated.status).toBe(200);
  await expectMatchingRows(maintainer, 'servers', `providerId=${id}`, [server], ['Picker server']);
  await expectMatchingRows(maintainer, 'domains', `registrarId=${id}&dnsProviderId=${id}`, [domain], ['picker.example.test']);
  const newAssociation = await maintainer.fetch('/inventory/servers', json({ values: { name: 'Ineligible provider', provider: id } }));
  expect(newAssociation.status).toBe(400);
  expect(await newAssociation.json()).toMatchObject({ error: { fieldViolations: [{ field: 'provider' }] } });
});

test('imports Excel rows as new only and exports all permitted filtered rows', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const prefix = '/inventory/providers/workbook';
  const template = await admin.fetch(`${prefix}/template`);
  expect(template.status).toBe(200);
  expect(template.headers.get('content-type')).toContain('spreadsheetml');
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await template.arrayBuffer());
  const sheet = book.worksheets[0];
  expect(sheet.getRow(1).getCell(1).text).toBe('name');
  expect(sheet.getRow(1).values).not.toContain('id');
  sheet.getRow(2).getCell(1).value = 'Northwind Excel';
  const bytes = Buffer.from(await book.xlsx.writeBuffer());
  const mutation = json({ base64: bytes.toString('base64') });
  const imported = await admin.fetch(`${prefix}/import`, mutation);
  expect(imported.status).toBe(200);
  expect(await imported.json()).toMatchObject({ data: { count: 1 } });
  const replay = await admin.fetch(`${prefix}/import`, mutation);
  expect(await replay.json()).toMatchObject({ data: { count: 1 } });
  const duplicate = await admin.fetch(`${prefix}/import`, json({ base64: bytes.toString('base64') }));
  expect(duplicate.status).toBe(409);
  sheet.getRow(2).getCell(1).value = { formula: '2+2', result: 4 };
  const formula = Buffer.from(await book.xlsx.writeBuffer()).toString('base64');
  const refused = await admin.fetch(`${prefix}/import`, json({ base64: formula }));
  expect(refused.status).toBe(400);
  expect(await refused.json()).toMatchObject({ error: { reason: 'INVALID_WORKBOOK' } });
  const report = await admin.fetch(`${prefix}/export?q=Northwind`);
  expect(report.status).toBe(200);
  const exported = new ExcelJS.Workbook();
  await exported.xlsx.load(await report.arrayBuffer());
  const entries: string[] = [];
  exported.worksheets[0].eachRow((row) => row.eachCell((cell) => entries.push(cell.text)));
  expect(entries.filter((value) => value === 'Northwind Excel')).toHaveLength(1);
});

test('counts filtered, visible expiry buckets independently of the selected bucket', async ({ app, testApp, request }) => {
  expect((await request('/inventory/servers/expiryCounts')).status).toBe(401);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const midnight = new Date();
  midnight.setUTCHours(0, 0, 0, 0);
  const date = (days: number) => new Date(midnight.getTime() + days * 86_400_000).toISOString().slice(0, 10);
  const visible: string[] = [];
  for (const [name, expiresAt, enabled] of [
    ['Expiry Past', date(-1), true], ['Expiry Today', date(0), true], ['Expiry Tomorrow', date(1), true],
    ['Expiry Boundary', date(30), true], ['Expiry Later', date(31), true], ['Expiry Undated', null, true],
    ['Expiry Disabled', date(-12), false], ['Outside Title', date(-15), true],
  ] as const) visible.push(await createRecord(admin, 'servers', { name, expiresAt, enabled }));
  await createRecord(admin, 'servers', { name: 'Expiry Hidden', expiresAt: date(-1), enabled: true });
  const role = 'scoped-expiry-summary';
  await app.container.resolve(authorizationToken).permissionSets.create({
    key: role,
    grants: [
      { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
      { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [
        { action: 'view', policy: { type: 'composite', scopes: { servers: selection.records(visible) } } },
      ] },
    ],
  });
  const password = randomUUID();
  for (const [username, roleKey] of [['expiry_reader', role], ['expiry_member', 'member']]) {
    expect((await admin.fetch('/users', json({ username, name: username, email: `${username}@example.test`, password, roleScopes: { app: [roleKey] } }))).status).toBe(201);
  }
  const member = await signIn(testApp, { username: 'expiry_member', password });
  expect((await member.fetch('/inventory/servers/expiryCounts')).status).toBe(403);
  const reader = await signIn(testApp, { username: 'expiry_reader', password });
  const summary = await reader.fetch('/inventory/servers/expiryCounts?expiry=expired&enabled=true&title=Expiry');
  expect(summary.status).toBe(200);
  expect(await summary.json()).toEqual({ data: { total: 6, upcoming: 2, today: 1, expired: 1, missing: 1, reminders: 0 } });
  const upcoming = await reader.fetch('/inventory/servers?expiry=upcoming&enabled=true&title=Expiry&sort=expiresAt');
  expect(upcoming.status).toBe(200);
  expect(listSchema.parse(await upcoming.json()).data.map(({ id }) => id)).toEqual([visible[2], visible[3]]);
});

test('ANDs field filters and returns the same matches from the list and workbook', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const create = createRecord.bind(undefined, admin);
  const provider = await create('providers', { name: 'Atlas Carrier', website: 'https://atlas.example.test/hosting', enabled: false });
  const registrar = await create('providers', { name: 'Atlas Registrar', website: 'https://atlas.example.test/hosting' });
  await create('providers', { name: 'Atlas Unmatched', website: 'https://different.example.test', enabled: false });
  await expectMatchingRows(admin, 'providers', 'title=ATLAS&website=HOSTING&enabled=false', [provider], ['Atlas Carrier']);

  const base = { name: 'Atlas Node', provider: registrar, region: 'Frankfurt', expiresAt: '2032-02-29', assignee: admin.user.id, notes: 'Cohort Atlas' };
  const server = await create('servers', base);
  await create('servers', { ...base, name: 'Atlas Region', region: 'Oslo' });
  await create('servers', { ...base, name: 'Atlas Earlier', expiresAt: '2032-02-28' });
  await create('servers', { ...base, name: 'Atlas Later', expiresAt: '2032-03-01' });
  await create('servers', { ...base, name: 'Atlas Disabled Node', enabled: false });
  await create('servers', { ...base, name: 'Atlas Undated', expiresAt: null });
  await create('servers', { ...base, name: 'Atlas Unassigned', assignee: null });
  await create('servers', { ...base, name: 'Atlas No Provider', provider: null });
  await create('servers', { ...base, name: 'Atlas Missing Notes', notes: null });
  await create('servers', { ...base, name: 'Unmatched Title' });
  await expectMatchingRows(admin, 'servers', `q=cohort&title=atlas&region=FRANK&enabled=true&providerId=${registrar}&ownerId=${admin.user.id}&expiresFrom=2032-02-29&expiresTo=2032-02-29`, [server], ['Atlas Node']);

  const domain = await create('domains', { domain: 'atlas-filter.example.test', owner: 'Atlas Team', registrar, dnsProvider: registrar, expiresAt: '2032-02-29' });
  await create('domains', { domain: 'atlas-other.example.test', owner: 'Different Team', registrar, dnsProvider: registrar, expiresAt: '2032-02-29' });
  await expectMatchingRows(admin, 'domains', `title=ATLAS&owner=LAS%20TEAM&registrarId=${registrar}&dnsProviderId=${registrar}&expiresTo=2032-02-29`, [domain], ['atlas-filter.example.test']);

  const deployment = await create('deployments', { subdomain: 'atlas-app', domain, server });
  await expectMatchingRows(admin, 'deployments', `title=LAS&domainId=${domain}&serverId=${server}`, [deployment], ['atlas-app']);
  const docker = await create('dockers', { name: 'Atlas Docker', image: 'example/atlas-worker:2', server });
  await create('dockers', { name: 'Atlas Unmatched Docker', image: 'example/other:1', server });
  await expectMatchingRows(admin, 'dockers', `title=ATLAS&image=WORKER&serverId=${server}`, [docker], ['Atlas Docker']);
});

test('combines nested groups with legacy filters and shares selections across list, expiry counts and workbook', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const create = createRecord.bind(undefined, admin);
  const aaa = await create('providers', { name: 'AAA Carrier' });
  const zzz = await create('providers', { name: 'ZZZ Carrier' });
  const blocked = await create('providers', { name: 'Blocked Carrier' });
  const base = { name: 'Cluster Alpha', enabled: true, expiresAt: '2032-02-29', price: 19.99, cpu: 8, notes: 'Reserved 50%_off' };
  const priced = await create('servers', { ...base, provider: zzz, remind: true });
  const undated = await create('servers', { ...base, name: 'Cluster Beta', provider: aaa, notes: null, expiresAt: null, price: null });
  await create('servers', { ...base, name: 'Cluster Disabled', provider: aaa, enabled: false });
  await create('servers', { ...base, name: 'Cluster Blocked', provider: blocked, notes: null });
  await create('servers', { ...base, name: 'Cluster Other Price', provider: zzz, price: 20.01 });
  await create('servers', { ...base, name: 'Cluster Earlier', provider: zzz, expiresAt: '2032-02-28' });
  await create('servers', { ...base, name: 'Cluster Small', provider: zzz, cpu: 7 });
  await create('servers', { ...base, name: 'Cluster VIP', provider: aaa, notes: 'VIP only 50XXoff' });
  const filters = { op: 'and', conditions: [
    { field: 'provider', op: 'in', value: [aaa, zzz, blocked] },
    { field: 'provider', op: 'notIn', value: [blocked] },
    { op: 'or', conditions: [
      { op: 'and', conditions: [
        { field: 'price', op: 'lte', value: 20 }, { field: 'cpu', op: 'gte', value: 8 },
        { field: 'expiresAt', op: 'gte', value: '2032-02-29' }, { field: 'notes', op: 'contains', value: '50%_OFF' },
      ] },
      { op: 'and', conditions: [
        { field: 'name', op: 'contains', value: 'BETA' }, { field: 'notes', op: 'excludes', value: 'vip' },
      ] },
    ] },
  ] };
  const query = new URLSearchParams({ title: 'Cluster', enabled: 'true', conditions: JSON.stringify(filters), sort: 'provider' });
  await expectMatchingRows(admin, 'servers', String(query), [undated, priced], ['Cluster Beta', 'Cluster Alpha']);
  const page = await admin.fetch(`/inventory/servers?${query}&pageSize=1&page=2`);
  expect(page.status).toBe(200);
  expect(listSchema.parse(await page.json())).toMatchObject({ data: [{ id: priced }], meta: { total: 2 } });
  const counts = await admin.fetch(`/inventory/servers/expiryCounts?${query}&expiry=missing`);
  expect(counts.status).toBe(200);
  expect(await counts.json()).toMatchObject({ data: { total: 2, missing: 1, reminders: 1 } });
  await expectMatchingRows(admin, 'servers', `${query}&expiry=missing`, [undated], ['Cluster Beta']);
  await expectMatchingRows(admin, 'servers', `${query}&expiry=reminders`, [priced], ['Cluster Alpha']);

  const prior = await admin.fetch(`/inventory/servers/${priced}`);
  expect(prior.status).toBe(200);
  expect(z.object({ data: z.object({ createdAt: z.iso.datetime() }) }).safeParse(await prior.json()).success).toBe(true);
  // Make the fixture timestamps distinct independently of CI request timing.
  const ids = [priced, undated];
  const connection = app.container.resolve(databaseManagerToken).connection();
  for (const [index, id] of ids.entries()) {
    await connection.repository('infraServers').updateOne({ filter: { id }, values: { createdAt: `2026-01-0${index + 1}T00:00:00.000Z` } });
  }
  query.set('sort', 'createdAt');
  await expectMatchingRows(admin, 'servers', String(query), ids, ['Cluster Alpha', 'Cluster Beta']);
  query.set('order', 'desc');
  await expectMatchingRows(admin, 'servers', String(query), [undated, priced], ['Cluster Beta', 'Cluster Alpha']);
  const before = await admin.fetch(`/inventory/servers/${priced}`);
  const timestamp = z.object({ data: z.object({ createdAt: z.iso.datetime() }) }).parse(await before.json()).data.createdAt;
  const updated = await admin.fetch(`/inventory/servers/${priced}`, json({ values: { region: 'Updated region' } }, 'PATCH'));
  expect(updated.status).toBe(200);
  expect(await updated.json()).toMatchObject({ data: { createdAt: timestamp } });
});

test('filters to-many relations by any selected visible target or no selected visible target', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const create = createRecord.bind(undefined, admin);
  const first = await create('domains', { domain: 'first.multi.example.test' });
  const second = await create('domains', { domain: 'second.multi.example.test' });
  const linked = await create('servers', { name: 'Multi linked', domains: [first, second] });
  const empty = await create('servers', { name: 'Multi empty' });
  for (const [op, ids, names] of [['in', [linked], ['Multi linked']], ['notIn', [empty], ['Multi empty']]] as const) {
    const query = new URLSearchParams({ title: 'Multi', conditions: JSON.stringify({ op: 'and', conditions: [
      { field: 'domains', op, value: [randomUUID(), second] },
    ] }) });
    await expectMatchingRows(admin, 'servers', String(query), [...ids], [...names]);
  }
});

test('validates kind, field, boolean and date criteria on both read routes', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  for (const [kind, query, field] of [
    ['unknown', 'title=Atlas', 'kind'],
    ['providers', 'enabled=0', 'enabled'],
    ['providers', 'region=North', 'region'],
    ['providers', `dnsProviderId=${randomUUID()}`, 'dnsProviderId'],
    ['domains', 'expiresFrom=2031-02-29', 'expiresFrom'],
    ['servers', 'expiresFrom=2026-12-31&expiresTo=2026-01-01', 'expiresTo'],
  ]) {
    for (const suffix of ['', '/workbook/export']) {
      const response = await admin.fetch(`/inventory/${kind}${suffix}?${query}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { fieldViolations: [{ field }] } });
    }
  }
  for (const suffix of ['', '/workbook/export']) {
    expect((await admin.fetch(`/inventory/providers${suffix}?notAFilter=value`)).status).toBe(400);
  }
});

test('rejects malformed, oversized and incompatible advanced query operands on all read paths', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const sample = { field: 'name', op: 'contains', value: 'scope' };
  const wrap = (condition: unknown) => ({ op: 'and', conditions: [condition] });
  const invalid = [
    '{', JSON.stringify({ op: 'and', conditions: [] }),
    JSON.stringify(wrap(wrap(wrap(wrap(sample))))),
    JSON.stringify({ op: 'and', conditions: Array.from({ length: 16 }, () => sample) }),
    JSON.stringify(wrap({ ...sample, value: 'x'.repeat(4801) })),
    ...[
      { ...sample, field: 'notAField' }, { ...sample, field: 'price' }, { ...sample, field: 'createdBy' },
      { field: 'cpu', op: 'lt', value: 1.5 }, { field: 'expiresAt', op: 'eq', value: '2031-02-29' },
      { field: 'provider', op: 'in', value: [] }, { field: 'provider', op: 'notIn', value: ['invalid-id'] },
    ].map((condition) => JSON.stringify(wrap(condition))),
  ];
  for (const suffix of ['', '/expiryCounts', '/workbook/export']) {
    for (const conditions of invalid) {
      const response = await admin.fetch(`/inventory/servers${suffix}?${new URLSearchParams({ conditions })}`);
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: { fieldViolations: [{ field: 'conditions' }] } });
    }
  }
});

test('advanced criteria cannot expand root or relation scope, and do not grant Export', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const logoUrl = 'https://scope-visible.example/logo.jpg';
  const visibleProvider = await createRecord(admin, 'providers', { name: 'Scope Visible Provider', logoUrl });
  const hiddenProvider = await createRecord(admin, 'providers', { name: 'Scope Hidden Provider', logoUrl: 'https://scope-hidden.example/logo.jpg' });
  const visible = await createRecord(admin, 'servers', { name: 'Scope Visible Server', region: 'Scope Zone', provider: visibleProvider });
  const hidden = await createRecord(admin, 'servers', { name: 'Scope Hidden Server', region: 'Scope Zone', provider: visibleProvider });
  const hiddenByExport = await createRecord(admin, 'servers', { name: 'Scope Not Exportable', region: 'Different Zone', provider: visibleProvider });
  const linkedToHidden = await createRecord(admin, 'servers', { name: 'Scope Hidden Link', region: 'Scope Zone', provider: hiddenProvider });
  const role = 'scoped-inventory-filters';
  await app.container.resolve(authorizationToken).permissionSets.create({
    key: role,
    grants: [
      { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
      { resource: { type: 'composite', id: 'infraBook.servers' }, actions: [
        { action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([visible, linkedToHidden, hiddenByExport]) } } },
        { action: 'export', policy: { type: 'composite', scopes: { servers: selection.records([visible, linkedToHidden, hidden]) } } },
      ] },
      { resource: { type: 'composite', id: 'infraBook.serviceProviders' }, actions: [
        { action: 'view', policy: { type: 'composite', scopes: { providers: selection.records([visibleProvider]) } } },
      ] },
    ],
  });
  async function signInWithRole(username: string, roleKey: string) {
    const password = randomUUID();
    const account = await admin.fetch('/users', json({
      username, name: username, email: `${username}@example.test`, password, roleScopes: { app: [roleKey] },
    }));
    expect(account.status).toBe(201);
    return signIn(testApp, { username, password });
  }
  const scoped = await signInWithRole('inventory_scoped_filter', role);
  const totals = await scoped.fetch('/inventoryTotals');
  expect(totals.status).toBe(200);
  expect(await totals.json()).toEqual({ data: { servers: 3 } });
  const direct = await scoped.fetch(`/inventory/servers/${linkedToHidden}`);
  expect(direct.status).toBe(200);
  expect(await direct.json()).toMatchObject({ data: { id: linkedToHidden, provider: null } });
  await expectMatchingRows(scoped, 'servers', `title=Scope&region=Scope&providerId=${visibleProvider}`, [visible], ['Scope Visible Server']);
  for (const id of [hiddenProvider, randomUUID()]) {
    await expectMatchingRows(scoped, 'servers', `providerId=${id}`, [], []);
  }
  const group = (op: 'in' | 'notIn', id: string) => new URLSearchParams({ title: 'Scope', region: 'Scope', sort: 'provider', conditions: JSON.stringify({
    op: 'or', conditions: [{ field: 'provider', op, value: [id] }],
  }) });
  for (const id of [hiddenProvider, randomUUID()]) {
    await expectMatchingRows(scoped, 'servers', String(group('in', id)), [], []);
    await expectMatchingRows(scoped, 'servers', String(group('notIn', id)), [visible, linkedToHidden], ['Scope Visible Server', 'Scope Hidden Link']);
  }
  const scopedPage = await scoped.fetch(`/inventory/servers?${group('notIn', hiddenProvider)}&pageSize=1&page=2`);
  expect(scopedPage.status).toBe(200);
  expect(listSchema.parse(await scopedPage.json())).toMatchObject({ data: [{ id: linkedToHidden, provider: null }], meta: { total: 2 } });
  const nonExportable = await scoped.fetch('/inventory/servers?title=Not%20Exportable');
  expect(nonExportable.status).toBe(200);
  expect(listSchema.parse(await nonExportable.json()).data.map(({ id }) => id)).toEqual([hiddenByExport]);
  const workbook = await scoped.fetch('/inventory/servers/workbook/export?title=Not%20Exportable');
  expect(workbook.status).toBe(200);
  const exported = new ExcelJS.Workbook();
  await exported.xlsx.load(await workbook.arrayBuffer());
  expect(exported.worksheets[0].rowCount).toBe(1);

  const choices = await scoped.fetch('/inventory/servers/choices/provider?includeDisabled=true&q=Scope');
  expect(choices.status).toBe(200);
  expect(await choices.json()).toEqual({ data: [{ id: visibleProvider, label: 'Scope Visible Provider' }], meta: { total: 1 } });
  const logos = await scoped.fetch(`/inventory/servers/choices/provider?ids=${visibleProvider},${hiddenProvider}&includeLogo=true`);
  expect(logos.status).toBe(200);
  expect(await logos.json()).toEqual({ data: [{ id: visibleProvider, label: 'Scope Visible Provider', logoUrl }], meta: { total: 1 } });
  // Without the target action, filtering its relation is forbidden even though the root is exportable.
  for (const suffix of ['', '/workbook/export']) {
    expect((await scoped.fetch(`/inventory/servers${suffix}?ownerId=${admin.user.id}`)).status).toBe(403);
    expect((await scoped.fetch(`/inventory/servers${suffix}?sort=assignee`)).status).toBe(403);
    const conditions = JSON.stringify({ op: 'or', conditions: [
      { field: 'name', op: 'contains', value: 'Scope' }, { field: 'assignee', op: 'notIn', value: [admin.user.id] },
    ] });
    expect((await scoped.fetch(`/inventory/servers${suffix}?${new URLSearchParams({ conditions })}`)).status).toBe(403);
  }

  const reader = await signInWithRole('inventory_reader_filter', 'inventory-reader');
  expect((await reader.fetch('/inventory/servers?region=Scope')).status).toBe(200);
  expect((await reader.fetch('/inventory/servers/workbook/export?region=Scope')).status).toBe(403);
});

test('workbook exports only chosen authorized columns and keeps record IDs', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const recordId = await createRecord(admin, 'servers', { name: 'Workbook sample', region: 'Private region', assignee: admin.user.id });
  const path = '/inventory/servers/workbook';
  const available = await admin.fetch(`${path}/exportFields`);
  expect(available.status).toBe(200);
  expect(await available.json()).toMatchObject({ data: expect.arrayContaining(['name', 'region', 'assigneeName']) });
  const response = await admin.fetch(`${path}/export?title=Workbook&columns=name,assigneeName`);
  expect(response.status).toBe(200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.arrayBuffer());
  const sheet = workbook.worksheets[0];
  expect(sheet.getRow(1).cellCount).toBe(3);
  expect([1, 2, 3].map((column) => sheet.getCell(1, column).value)).toEqual(['name', 'assigneeName', 'id']);
  expect([1, 2, 3].map((column) => sheet.getCell(2, column).value)).toEqual(['Workbook sample', admin.user.name, recordId]);
  expect((await admin.fetch(`${path}/export?columns=assigneeUsername`)).status).toBe(403);
});
