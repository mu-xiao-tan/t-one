import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken, createAppAuthorization, defineDatabasePermission } from '@nocobase/app-plugin-authorization/server';
import { defineCompositeResource, selection, type PermissionGrant } from '@nocobase/authorization/core';
import { createAppTest, type TestApp } from '@nocobase/app-testing/server';
import ExcelJS from 'exceljs';
import { expect } from 'vitest';
import { z } from 'zod';
import { InventoryService } from '../../server/providers/inventory.js';
import { createStandaloneServer } from '../../server/standalone.js';
import type { InventoryKind } from '../../shared/inventory.js';
import { paddedProviderThumbnail, providerThumbnail } from '../fixtures/provider-logo.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  connections: ['main'],
  config: {
    app: { publicOrigin: 'http://localhost', sampleData: false },
    auth: { secret: 'isolated-inventory-provider-links-tests' },
  },
});

function json(body: unknown, method = 'POST') {
  return {
    method,
    headers: {
      origin: 'http://localhost',
      'content-type': 'application/json',
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify(body),
  };
}

const recordSchema = z.looseObject({
  id: z.string(),
  relatedCounts: z.strictObject({ servers: z.number().optional(), domains: z.number().optional() }).optional(),
});
const singleSchema = z.object({ data: recordSchema });
const listSchema = z.object({ data: z.array(recordSchema), meta: z.object({ total: z.number() }) });

async function createRecord(session: TestSession, kind: InventoryKind, values: Record<string, unknown>) {
  const response = await session.fetch(`/inventory/${kind}`, json({ values }));
  expect(response.status).toBe(201);
  return singleSchema.parse(await response.json()).data.id;
}

async function list(session: TestSession, kind: InventoryKind, query: string) {
  const response = await session.fetch(`/inventory/${kind}?${query}`);
  expect(response.status).toBe(200);
  return listSchema.parse(await response.json());
}

async function exportSheet(session: TestSession, kind: InventoryKind, query: string) {
  const response = await session.fetch(`/inventory/${kind}/workbook/export?${query}`);
  expect(response.status).toBe(200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(await response.arrayBuffer());
  return workbook.worksheets[0];
}

async function expectMatches(session: TestSession, kind: 'domains' | 'servers', query: string, records: readonly [id: string, title: string][]) {
  const ordered = `${query}&sort=${kind === 'domains' ? 'domain' : 'name'}`;
  const result = await list(session, kind, ordered);
  expect(result.meta.total).toBe(records.length);
  expect(result.data.map(({ id }) => id)).toEqual(records.map(([id]) => id));
  const sheet = await exportSheet(session, kind, ordered);
  const titles: string[] = [];
  sheet.eachRow((row, index) => { if (index > 1) titles.push(row.getCell(1).text); });
  expect(titles).toEqual(records.map(([, title]) => title));
}

const resources = { providers: 'infraBook.serviceProviders', servers: 'infraBook.servers', domains: 'infraBook.domains' } as const;
type LinkedKind = keyof typeof resources;

function pageGrant(kind: LinkedKind): PermissionGrant {
  return { resource: { type: 'page', id: resources[kind] }, actions: [{ action: 'access' }] };
}

function readGrant(kind: LinkedKind, ids: string[], actions: ('view' | 'export')[] = ['view']): PermissionGrant {
  return {
    resource: { type: 'composite', id: resources[kind] },
    actions: actions.map((action) => ({ action, policy: { type: 'composite', scopes: { [kind]: selection.records(ids) } } })),
  };
}

async function signInWithGrants(testApp: TestApp, admin: TestSession, key: string, grants: PermissionGrant[]) {
  await testApp.application.container.resolve(authorizationToken).permissionSets.create({ key, grants });
  const username = key.replaceAll('-', '_');
  const password = randomUUID();
  const account = await admin.fetch('/users', json({ username, password, name: username, email: `${username}@example.test`, roleScopes: { app: [key] } }));
  expect(account.status).toBe(201);
  return signIn(testApp, { username, password });
}

test('counts each related row once and agrees with both drill-down and workbook filters', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const create = createRecord.bind(undefined, admin);
  const provider = await create('providers', { name: 'Drill-down Carrier' });
  const empty = await create('providers', { name: 'Drill-down Empty' });
  const perKind = `providerId=${provider}`;
  const server: [string, string] = [await create('servers', { name: 'Drill-down Server', provider, enabled: false }), 'Drill-down Server'];
  const same: [string, string] = [await create('domains', { domain: 'both.drill.example.test', registrar: provider, dnsProvider: provider }), 'both.drill.example.test'];
  const dns: [string, string] = [await create('domains', { domain: 'dns.drill.example.test', dnsProvider: provider }), 'dns.drill.example.test'];
  const registrar: [string, string] = [await create('domains', { domain: 'registrar.drill.example.test', registrar: provider }), 'registrar.drill.example.test'];
  await create('domains', { domain: 'unrelated.drill.example.test' });

  const { data } = await list(admin, 'providers', 'title=Drill-down&sort=name');
  expect(data.map(({ id, relatedCounts }) => ({ id, relatedCounts }))).toEqual([
    { id: provider, relatedCounts: { servers: 1, domains: 3 } },
    { id: empty, relatedCounts: { servers: 0, domains: 0 } },
  ]);
  const detail = await admin.fetch(`/inventory/providers/${provider}`);
  expect(detail.status).toBe(200);
  expect(singleSchema.parse(await detail.json()).data).not.toHaveProperty('relatedCounts');
  const providers = await exportSheet(admin, 'providers', 'title=Drill-down');
  expect(providers.getRow(1).values).not.toContain('relatedCounts');

  await expectMatches(admin, 'servers', perKind, [server]);
  await expectMatches(admin, 'domains', perKind, [same, dns, registrar]);
  await expectMatches(admin, 'domains', `${perKind}&title=dns`, [dns]);
  await expectMatches(admin, 'domains', `registrarId=${provider}`, [same, registrar]);
  await expectMatches(admin, 'domains', `dnsProviderId=${provider}`, [same, dns]);
  await expectMatches(admin, 'domains', `providerId=${empty}`, []);
});

test('provider counts require destination page and View and never include records outside either scope', async ({ testApp, request }) => {
  expect((await request('/inventory/providers')).status).toBe(401);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const create = createRecord.bind(undefined, admin);
  const provider = await create('providers', { name: 'Scoped Carrier' });
  const hidden = await create('providers', { name: 'Scoped Hidden Carrier' });
  const server = await create('servers', { name: 'Scoped Server', provider });
  await create('servers', { name: 'Outside Server Scope', provider });
  const visible: [string, string] = [await create('domains', { domain: 'allowed.scope.example.test', registrar: provider, dnsProvider: provider }), 'allowed.scope.example.test'];
  const hiddenTarget = await create('domains', { domain: 'other.scope.example.test', registrar: hidden, dnsProvider: hidden });
  await create('domains', { domain: 'outside.scope.example.test', registrar: provider });
  const base = [pageGrant('providers'), readGrant('providers', [provider])];

  const limited = await signInWithGrants(testApp, admin, 'provider-links-page-action', [
    ...base, pageGrant('servers'), readGrant('domains', [visible[0], hiddenTarget]),
  ]);
  const deniedDestinations = await list(limited, 'providers', 'title=Scoped');
  expect(deniedDestinations.data.map(({ id }) => id)).toEqual([provider]);
  expect(deniedDestinations.data[0]).not.toHaveProperty('relatedCounts');
  for (const kind of ['servers', 'domains']) {
    expect((await limited.fetch(`/inventory/${kind}?providerId=${provider}`)).status).toBe(403);
  }

  const scoped = await signInWithGrants(testApp, admin, 'provider-links-scoped', [
    ...base, pageGrant('servers'), readGrant('servers', [server]), pageGrant('domains'),
    readGrant('domains', [visible[0], hiddenTarget], ['view', 'export']),
  ]);
  const permitted = await list(scoped, 'providers', 'title=Scoped');
  expect(permitted.data.map(({ id, relatedCounts }) => ({ id, relatedCounts }))).toEqual([
    { id: provider, relatedCounts: { servers: 1, domains: 1 } },
  ]);
  const servers = await list(scoped, 'servers', `providerId=${provider}`);
  expect(servers.meta.total).toBe(1);
  expect(servers.data.map(({ id }) => id)).toEqual([server]);
  expect(servers.data[0]).not.toHaveProperty('relatedCounts');
  expect((await scoped.fetch(`/inventory/servers/workbook/export?providerId=${provider}`)).status).toBe(403);
  await expectMatches(scoped, 'domains', `providerId=${provider}`, [visible]);
  await expectMatches(scoped, 'domains', `providerId=${hidden}`, []);
  await expectMatches(scoped, 'domains', `providerId=${randomUUID()}`, []);

  const noProviderView = await signInWithGrants(testApp, admin, 'provider-links-no-target-view', [
    pageGrant('providers'), pageGrant('domains'), readGrant('domains', [visible[0]], ['view', 'export']),
  ]);
  expect((await noProviderView.fetch('/inventory/providers')).status).toBe(403);
  expect((await list(noProviderView, 'domains', 'title=allowed')).data[0]).not.toHaveProperty('registrar');
  for (const suffix of ['', '/workbook/export']) {
    expect((await noProviderView.fetch(`/inventory/domains${suffix}?providerId=${provider}`)).status).toBe(403);
  }
});

test('uses only readable fields and relation edges for counts, list, detail, and export', async ({ testApp, database, connection }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const provider = await createRecord(admin, 'providers', {
    name: 'Relation-restricted Carrier', logoUrl: 'https://cdn.example.test/private-logo.svg', notes: 'Restricted provider notes',
  });
  expect(await (await admin.fetch(`/inventory/providers/${provider}`)).json()).toMatchObject({
    data: { logoUrl: 'https://cdn.example.test/private-logo.svg', notes: 'Restricted provider notes' },
  });
  const allowed = await createRecord(admin, 'domains', { domain: 'registrar.partial.example.test', registrar: provider });
  const dnsOnly = await createRecord(admin, 'domains', { domain: 'hidden.partial.example.test', dnsProvider: provider });
  const server = await createRecord(admin, 'servers', { name: 'Relation-restricted Server', provider });

  // Relation capabilities are code-defined, so this fixture declares a variant of the
  // same resources in a real authorization instance backed by the same test database.
  const authz = createAppAuthorization({ database, connection });
  for (const collection of ['infraDomains', 'infraServers', 'infraServiceProviders']) {
    authz.database.collections.add({ name: collection, title: collection });
  }
  const domains = defineDatabasePermission((p) => p.collection('infraDomains')
    .read((r) => r.fields('id', 'domain').relation('registrar', (edge) => edge.fields('id'))));
  const servers = defineDatabasePermission((p) => p.collection('infraServers').read(['id', 'name']));
  const providers = defineDatabasePermission((p) => p.collection('infraServiceProviders').read(['id', 'name']));
  authz.compositeResources.define(defineCompositeResource(resources.domains, (r) => r
    .action('view', (a) => a.grant('domains', domains)).action('export', (a) => a.grant('domains', domains))));
  authz.compositeResources.define(defineCompositeResource(resources.servers, (r) => r.action('view', (a) => a.grant('servers', servers))));
  authz.compositeResources.define(defineCompositeResource(resources.providers, (r) => r.action('view', (a) => a.grant('providers', providers))));
  const key = 'provider-links-readable-edges';
  const password = randomUUID();
  const username = 'provider_links_readable_edges';
  expect((await admin.fetch('/users', json({ username, password, name: username, email: `${username}@example.test` }))).status).toBe(201);
  const user = await signIn(testApp, { username, password });
  await authz.permissionSets.create({ key, grants: [
    pageGrant('providers'), pageGrant('servers'), pageGrant('domains'),
    readGrant('providers', [provider]), readGrant('servers', [server]), readGrant('domains', [allowed, dnsOnly], ['view', 'export']),
  ] });
  const principal = { type: 'user', id: user.user.id };
  await authz.permissionSets.assign({ permissionSet: key, subject: principal });
  const service = new InventoryService(database, authz);
  const result = await service.list(authz.for({ principal }), 'providers', { page: 1, pageSize: 20 });
  expect(result.data.map(({ id, relatedCounts }) => ({ id, relatedCounts }))).toEqual([{ id: provider, relatedCounts: { domains: 1 } }]);
  const lookup = await service.list(authz.for({ principal }), 'domains', { providerId: provider, page: 1, pageSize: 20 });
  expect(lookup.meta.total).toBe(1);
  expect(lookup.data).toEqual([expect.objectContaining({ id: allowed, registrar: provider })]);
  expect(lookup.data[0]).not.toHaveProperty('dnsProvider');
  const providerDetail = await service.get(authz.for({ principal }), 'providers', provider);
  expect(providerDetail).toMatchObject({ id: provider, name: 'Relation-restricted Carrier' });
  expect(providerDetail).not.toHaveProperty('logoUrl');
  expect(providerDetail).not.toHaveProperty('notes');
  expect(providerDetail).not.toHaveProperty('updatedAt');
  expect(providerDetail).not.toHaveProperty('relatedCounts');
  const domainDetail = await service.get(authz.for({ principal }), 'domains', allowed);
  expect(domainDetail).toMatchObject({ id: allowed, registrar: provider });
  expect(domainDetail).not.toHaveProperty('dnsProvider');
  const exported = await service.exportInventory(authz.for({ principal }), 'domains', { providerId: provider }, 20);
  expect(exported.records.map(({ id }) => id)).toEqual([allowed]);
  expect(exported.fields).not.toContain('dnsProvider');
  await expect(service.list(authz.for({ principal }), 'servers', { providerId: provider, page: 1, pageSize: 20 }))
    .rejects.toMatchObject({ status: 'PERMISSION_DENIED' });
  await expect(service.list(authz.for({ principal }), 'domains', { sort: 'registrar', page: 1, pageSize: 20 }))
    .rejects.toMatchObject({ status: 'PERMISSION_DENIED' });
  await expect(service.list(authz.for({ principal }), 'domains', { sort: 'createdAt', page: 1, pageSize: 20 }))
    .rejects.toMatchObject({ status: 'PERMISSION_DENIED' });
  await expect(service.expiryCounts(authz.for({ principal }), 'domains', {}))
    .rejects.toMatchObject({ status: 'PERMISSION_DENIED' });
});

test('validates provider logo URLs, persists changes and clears them, and round-trips workbook cells as text', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const logoUrl = 'https://cdn.example.test/brand.svg?size=40';
  const provider = await createRecord(admin, 'providers', { name: 'URL Carrier', logoUrl: ` ${logoUrl} `, website: 'http://example.test/' });
  const path = `/inventory/providers/${provider}`;
  for (const invalid of [
    'http://cdn.example.test/brand.svg', 'data:image/png;base64,AAAA', '//cdn.example.test/brand.svg',
    'https://credentials@example.test/brand.svg', `https://cdn.example.test/${'a'.repeat(2048)}`,
  ]) {
    const response = await admin.fetch(path, json({ values: { logoUrl: invalid } }, 'PATCH'));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { reason: 'INVALID_INVENTORY_FIELD', fieldViolations: [{ field: 'logoUrl' }] } });
  }
  const stored = await admin.fetch(path);
  expect(stored.status).toBe(200);
  expect(await stored.json()).toMatchObject({ data: { id: provider, logoUrl, website: 'http://example.test/' } });
  const clear = await admin.fetch(path, json({ values: { logoUrl: null } }, 'PATCH'));
  expect(clear.status).toBe(200);
  expect(await (await admin.fetch(path)).json()).toMatchObject({ data: { id: provider, logoUrl: null } });

  const template = await admin.fetch('/inventory/providers/workbook/template');
  expect(template.status).toBe(200);
  const input = new ExcelJS.Workbook();
  await input.xlsx.load(await template.arrayBuffer());
  const sheet = input.worksheets[0];
  let logoColumn = 0;
  sheet.getRow(1).eachCell((cell, column) => { if (cell.text === 'logoUrl') logoColumn = column; });
  expect(logoColumn).toBeGreaterThan(0);
  sheet.getCell(2, 1).value = 'Workbook Logo Carrier';
  sheet.getCell(2, logoColumn).value = logoUrl;
  sheet.getCell(3, 1).value = 'Workbook Insecure Logo';
  sheet.getCell(3, logoColumn).value = 'http://cdn.example.test/logo.svg';
  const rejected = await admin.fetch('/inventory/providers/workbook/import', json({ base64: Buffer.from(await input.xlsx.writeBuffer()).toString('base64') }));
  expect(rejected.status).toBe(400);
  expect(await rejected.json()).toMatchObject({ error: { fieldViolations: [{ field: 'rows.3.logoUrl' }] } });
  expect((await list(admin, 'providers', 'title=Workbook')).data).toEqual([]);

  sheet.spliceRows(3, 1);
  const imported = await admin.fetch('/inventory/providers/workbook/import', json({ base64: Buffer.from(await input.xlsx.writeBuffer()).toString('base64') }));
  expect(imported.status).toBe(200);
  expect(await imported.json()).toMatchObject({ data: { count: 1 } });
  expect((await list(admin, 'providers', 'title=Workbook')).data).toMatchObject([{ name: 'Workbook Logo Carrier', logoUrl }]);
  const exported = await exportSheet(admin, 'providers', 'title=Workbook');
  expect(exported.getCell(2, logoColumn).value).toBe(logoUrl);
});

test('persists bounded uploaded JPEGs and round-trips them through Excel without granting readers writes', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const thumbnail = paddedProviderThumbnail(32_000);
  expect(thumbnail.length).toBeLessThanOrEqual(32_000);
  expect(thumbnail.length).toBeGreaterThan(31_990);
  const provider = await createRecord(admin, 'providers', { name: 'Uploaded JPEG Carrier', logoUrl: thumbnail });
  const path = `/inventory/providers/${provider}`;
  const reader = await signInWithGrants(testApp, admin, 'uploaded-logo-reader', [pageGrant('providers'), readGrant('providers', [provider])]);
  expect(await (await reader.fetch(path)).json()).toMatchObject({ data: { id: provider, logoUrl: thumbnail } });
  expect((await reader.fetch(path, json({ values: { logoUrl: null } }, 'PATCH'))).status).toBe(403);

  const encoded = Buffer.from(providerThumbnail.slice(23), 'base64');
  const frame = encoded.indexOf(Buffer.from([0xff, 0xc0]));
  expect(frame).toBeGreaterThanOrEqual(0);
  const wrongDimensions = Buffer.from(encoded);
  wrongDimensions.writeUInt16BE(191, frame + 5);
  const withoutEndMarker = encoded.subarray(0, -2);
  const invalidLogos = [
    'data:image/svg+xml;base64,PHN2Zy8+',
    'data:image/jpeg;base64,PHN2Zy8+',
    `data:image/jpeg;base64,${wrongDimensions.toString('base64')}`,
    `data:image/jpeg;base64,${withoutEndMarker.toString('base64')}`,
    providerThumbnail.replace(/=$/u, ''),
    paddedProviderThumbnail(32_010),
  ];
  for (const logoUrl of invalidLogos) {
    const rejected = await admin.fetch(path, json({ values: { logoUrl } }, 'PATCH'));
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: { reason: 'INVALID_INVENTORY_FIELD', fieldViolations: [{ field: 'logoUrl' }] } });
  }

  const sheet = await exportSheet(admin, 'providers', 'title=Uploaded%20JPEG%20Carrier');
  let logoColumn = 0;
  sheet.getRow(1).eachCell((cell, column) => { if (cell.text === 'logoUrl') logoColumn = column; });
  expect(logoColumn).toBeGreaterThan(0);
  expect(sheet.getCell(2, logoColumn).value).toBe(thumbnail);

  const template = await admin.fetch('/inventory/providers/workbook/template');
  expect(template.status).toBe(200);
  const input = new ExcelJS.Workbook();
  await input.xlsx.load(await template.arrayBuffer());
  const imported = input.worksheets[0];
  imported.getRow(1).eachCell((cell, column) => { if (cell.text === 'logoUrl') logoColumn = column; });
  imported.getCell(2, 1).value = 'Reimported JPEG Carrier';
  imported.getCell(2, logoColumn).value = thumbnail;
  const importedResponse = await admin.fetch('/inventory/providers/workbook/import', json({ base64: Buffer.from(await input.xlsx.writeBuffer()).toString('base64') }));
  expect(importedResponse.status).toBe(200);
  expect((await list(admin, 'providers', 'title=Reimported%20JPEG%20Carrier')).data).toMatchObject([{ logoUrl: thumbnail }]);

  const replaced = await admin.fetch(path, json({ values: { logoUrl: providerThumbnail } }, 'PATCH'));
  expect(replaced.status).toBe(200);
  expect(await (await reader.fetch(path)).json()).toMatchObject({ data: { id: provider, logoUrl: providerThumbnail } });
  const cleared = await admin.fetch(path, json({ values: { logoUrl: null } }, 'PATCH'));
  expect(cleared.status).toBe(200);
  expect(await (await reader.fetch(path)).json()).toMatchObject({ data: { id: provider, logoUrl: null } });
});
