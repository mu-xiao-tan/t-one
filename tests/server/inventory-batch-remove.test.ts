import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { apiDocsToken } from '@nocobase/app-server/router';
import { selection } from '@nocobase/authorization/core';
import { createAppTest } from '@nocobase/app-testing/server';
import { expect } from 'vitest';
import { z } from 'zod';
import { createStandaloneServer } from '../../server/standalone.js';
import type { InventoryKind } from '../../shared/inventory.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  connections: ['main'],
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-scope-inventory-batch-remove-no-production' },
  },
});

function operationKey() {
  return `${Date.now()}.${randomUUID()}`;
}

function write(body: unknown, key = operationKey()) {
  return {
    method: 'POST',
    headers: { origin: 'http://localhost', 'content-type': 'application/json', 'Idempotency-Key': key },
    body: JSON.stringify(body),
  };
}

async function createRecord(session: TestSession, kind: InventoryKind, values: Record<string, unknown>) {
  const response = await session.fetch(`/inventory/${kind}`, write({ values }));
  expect(response.status).toBe(201);
  return z.object({ data: z.object({ id: z.string() }) }).parse(await response.json()).data.id;
}

function remove(session: TestSession, kind: InventoryKind, ids: string[], key?: string) {
  return session.fetch(`/inventory/${kind}/batchRemove`, write({ ids }, key));
}

async function expectRemoved(session: TestSession, kind: InventoryKind, ids: string[]) {
  const response = await remove(session, kind, ids);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ data: { count: ids.length } });
  for (const id of ids) expect((await session.fetch(`/inventory/${kind}/${id}`)).status).toBe(404);
}

test('requires authentication and the existing delete grant, and intersects delete scope with view scope', async ({ app, testApp, request }) => {
  const path = '/inventory/servers';
  expect((await request(`${path}/batchRemove`, write({ ids: [randomUUID()] }))).status).toBe(401);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const shared = await createRecord(admin, 'servers', { name: 'Both scopes' });
  const viewOnly = await createRecord(admin, 'servers', { name: 'View scope only' });
  const deleteOnly = await createRecord(admin, 'servers', { name: 'Delete scope only' });
  const role = 'scoped-inventory-batch-remove';
  const authz = app.container.resolve(authorizationToken);
  const grants = (deletable: string[]) => [
    { resource: { type: 'page', id: 'infraBook.servers' }, actions: [{ action: 'access' }] },
    {
      resource: { type: 'composite', id: 'infraBook.servers' },
      actions: [
        { action: 'view', policy: { type: 'composite', scopes: { servers: selection.records([shared, viewOnly]) } } },
        ...(deletable.length ? [{ action: 'delete', policy: { type: 'composite', scopes: { servers: selection.records(deletable) } } }] : []),
      ],
    },
  ];
  await authz.permissionSets.create({ key: role, grants: grants([]) });
  const username = 'scoped_batch_remover';
  const password = randomUUID();
  const account = await admin.fetch('/users', write({
    username, name: username, email: `${username}@example.test`, password, roleScopes: { app: [role] },
  }));
  expect(account.status).toBe(201);
  const scoped = await signIn(testApp, { username, password });
  expect((await scoped.fetch(`${path}/${shared}`)).status).toBe(200);
  expect((await remove(scoped, 'servers', [shared])).status).toBe(403);

  await authz.permissionSets.update(role, { key: role, grants: grants([shared, deleteOnly]) });
  for (const outsideScope of [viewOnly, deleteOnly]) {
    const rejected = await remove(scoped, 'servers', [shared, outsideScope]);
    expect(rejected.status).toBe(404);
    expect(await rejected.json()).toMatchObject({ error: { reason: 'INVENTORY_NOT_FOUND' } });
    for (const id of [shared, outsideScope]) expect((await admin.fetch(`${path}/${id}`)).status).toBe(200);
  }

  const key = operationKey();
  const success = await remove(scoped, 'servers', [shared], key);
  expect(success.status).toBe(200);
  expect(await success.json()).toEqual({ data: { count: 1 } });
  expect((await admin.fetch(`${path}/${shared}`)).status).toBe(404);
  await authz.permissionSets.update(role, { key: role, grants: grants([deleteOnly]) });
  const replay = await remove(scoped, 'servers', [shared], key);
  expect(replay.status).toBe(403);
  expect(await replay.json()).toMatchObject({ error: { reason: 'REPLAY_FORBIDDEN' } });
});

test('keeps all rows and no receipt on reference failure, then replays the committed count for canonical IDs', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const server = await createRecord(admin, 'servers', { name: 'Second batch server' });
  const ids = [await createRecord(admin, 'servers', { name: 'First batch server' }), server].sort();
  const domain = await createRecord(admin, 'domains', { domain: 'batch-remove.example.test' });
  const deployment = await createRecord(admin, 'deployments', { subdomain: 'gateway', server, domain });
  const docker = await createRecord(admin, 'dockers', { name: 'gateway', image: 'example/gateway:3', server, deployments: [deployment] });
  const key = operationKey();
  const rejected = await remove(admin, 'servers', ids, key);
  expect(rejected.status).toBe(409);
  expect(await rejected.json()).toMatchObject({ error: { reason: 'INVENTORY_REFERENCED' } });
  for (const id of ids) expect((await admin.fetch(`/inventory/servers/${id}`)).status).toBe(200);

  await expectRemoved(admin, 'dockers', [docker]);
  await expectRemoved(admin, 'deployments', [deployment]);
  await expectRemoved(admin, 'domains', [domain]);
  const committed = await remove(admin, 'servers', ids, key);
  expect(committed.status).toBe(200);
  expect(committed.headers.get('Idempotency-Replayed')).toBe('false');
  expect(await committed.json()).toEqual({ data: { count: 2 } });
  for (const id of ids) expect((await admin.fetch(`/inventory/servers/${id}`)).status).toBe(404);

  const replay = await remove(admin, 'servers', [ids[1], ids[0], ids[1]], key);
  expect(replay.status).toBe(200);
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  expect(await replay.json()).toEqual({ data: { count: 2 } });
  const other = await createRecord(admin, 'servers', { name: 'Different selection' });
  const conflict = await remove(admin, 'servers', [ids[0], other], key);
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ error: { reason: 'OPERATION_CONFLICT' } });
  expect((await admin.fetch(`/inventory/servers/${other}`)).status).toBe(200);
});

test('rejects empty, oversized and partly missing selections without deleting an existing row', async ({ testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createRecord(admin, 'domains', { domain: 'invalid-batch.example.test' });
  const path = `/inventory/domains/${id}`;
  for (const ids of [[], Array.from({ length: 101 }, () => randomUUID())]) {
    const rejected = await remove(admin, 'domains', ids);
    expect(rejected.status).toBe(400);
    expect(await rejected.json()).toMatchObject({ error: { fieldViolations: [{ field: 'ids' }] } });
  }
  const missing = await remove(admin, 'domains', [id, randomUUID()]);
  expect(missing.status).toBe(404);
  expect(await missing.json()).toMatchObject({ error: { reason: 'INVENTORY_NOT_FOUND' } });
  expect((await admin.fetch(path)).status).toBe(200);
});

test('service providers reject bulk writes while retaining single-record edit and delete', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const id = await createRecord(admin, 'providers', { name: 'Single provider' });
  const path = '/inventory/providers';
  for (const [operation, input] of [
    ['batch', { ids: [id], values: { notes: 'Disallowed' } }],
    ['batchRemove', { ids: [id] }],
  ] as const) {
    const response = await admin.fetch(`${path}/${operation}`, write(input));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: { fieldViolations: [{ field: 'kind' }] } });
  }
  expect(await (await admin.fetch(`${path}/${id}`)).json()).toMatchObject({ data: { notes: null } });
  const authz = app.container.resolve(authorizationToken);
  const grants = (await authz.permissionSets.get('inventory-maintainer'))?.grants;
  expect(grants?.find(({ resource }) => resource.type === 'composite' && resource.id === 'infraBook.serviceProviders')?.actions.map(({ action }) => action))
    .toEqual(['view', 'create', 'edit', 'import', 'export', 'delete']);
  const edited = await admin.fetch(`${path}/${id}`, { ...write({ values: { notes: 'Edited' } }), method: 'PATCH' });
  expect(await edited.json()).toMatchObject({ data: { notes: 'Edited' } });
  expect((await admin.fetch(`${path}/${id}/remove`, write({}))).status).toBe(200);
  expect((await admin.fetch(`${path}/${id}`)).status).toBe(404);
});

test('declares the batch removal endpoint in OpenAPI', async ({ app }) => {
  const document = await app.container.resolve(apiDocsToken).getDocument();
  const route = document.paths?.['/api/inventory/{kind}/batchRemove']?.post;
  expect(route?.operationId).toBe('batchRemoveInventory');
  expect(Object.keys(route?.responses ?? {}).sort()).toEqual(['200', '400', '401', '403', '404', '409', '500']);
});
