import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
  type TestSession,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { userManagementServiceToken } from '@nocobase/app-plugin-users/server/tokens';
import { createAppTest, createTestApp } from '@nocobase/app-testing/server';
import { expect } from 'vitest';
import { createStandaloneServer } from '../../server/standalone.js';

const options = {
  createServer: createStandaloneServer,
  connections: ['main'],
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-disposable-infrabook-basic-data-backup' },
  },
};
const test = createAppTest(options);
const exportPath = '/dataBackup/export';
const importPath = '/dataBackup/import';
const policyPath = '/inventoryReminders/policy';

function post(
  input: unknown,
  key = `${Date.now()}.${randomUUID()}`,
): RequestInit {
  return {
    method: 'POST',
    headers: {
      origin: 'http://localhost',
      'content-type': 'application/json',
      'Idempotency-Key': key,
    },
    body: JSON.stringify(input),
  };
}

async function create(
  session: TestSession,
  kind: string,
  values: Record<string, unknown>,
): Promise<string> {
  const response = await session.fetch(`/inventory/${kind}`, post({ values }));
  expect(response.status).toBe(201);
  return (await response.json()).data.id;
}

test('only a ROOT session can export or import, including when a delegated role has wildcard grants', async ({
  app,
  request,
  testApp,
}) => {
  expect((await request(exportPath)).status).toBe(401);
  expect((await request(importPath, post({}))).status).toBe(401);
  const authorization = app.container.resolve(authorizationToken);
  await authorization.permissionSets.create({
    key: 'backup-test-delegate',
    title: 'Delegated admin',
    grants: [
      { resource: { type: 'page', id: '*' }, actions: [{ action: 'access' }] },
      {
        resource: { type: 'settings', id: '*' },
        actions: [{ action: 'read' }, { action: 'manage' }],
      },
    ],
  });
  const users = app.container.resolve(userManagementServiceToken);
  for (const [username, roles] of [
    ['backupdelegate', ['backup-test-delegate']],
    ['backupmember', []],
  ] as const) {
    const password = randomUUID();
    await users.create({
      username,
      name: username,
      email: `${username}@example.test`,
      password,
      roleScopes: { app: [...roles] },
    });
    const session = await signIn(testApp, { username, password });
    expect((await session.fetch(exportPath)).status).toBe(403);
    expect((await session.fetch(importPath, post({}))).status).toBe(403);
  }
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const schema = await root.fetch('/swagger');
  expect(schema.status).toBe(200);
  const { paths } = await schema.json();
  expect(paths[`/api${exportPath}`]?.get?.operationId).toBe('exportBasicData');
  expect(paths[`/api${importPath}`]?.post?.operationId).toBe('importBasicData');
});

test('round-trips the ledgers and expiry reminder configuration without carrying recipient accounts', async ({
  testApp,
}) => {
  const source = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const policy = {
    enabled: true,
    timezone: 'Europe/Paris',
    rules: {
      servers: [{ offsetDays: -10, time: '07:30', channels: ['inbox'] }],
      domains: [{ offsetDays: 0, time: '18:45', channels: ['inbox'] }],
    },
  };
  const saved = await source.fetch(policyPath, {
    ...post({ ...policy, revision: null, receivers: [source.user.id] }),
    method: 'PUT',
  });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({
    data: { receivers: [source.user.id] },
  });
  const provider = await create(source, 'providers', {
    name: 'Portable Provider',
    logoUrl: 'https://example.test/logo.png',
  });
  const server = await create(source, 'servers', {
    name: 'Portable Edge',
    provider,
    publicIps: ['192.0.2.51'],
    price: 9999999999999.99,
    remind: true,
  });
  const domain = await create(source, 'domains', {
    domain: 'portable.example.test',
    registrar: provider,
    dnsProvider: provider,
    servers: [server],
  });
  const deployment = await create(source, 'deployments', {
    subdomain: '@',
    domain,
    server,
  });
  const docker = await create(source, 'dockers', {
    name: 'Portable Web',
    server,
    image: 'example/web:1',
    deployments: [deployment],
  });
  const maintenance = `/inventory/servers/${server}/maintenance`;
  const maintenanceInput = { performedAt: '2028-02-29', summary: 'Fan replacement blocked', notes: null, result: 'failure' };
  const maintenanceResponse = await source.fetch(maintenance, post(maintenanceInput));
  expect(maintenanceResponse.status).toBe(201);
  const { data: maintenanceRecord } = await maintenanceResponse.json();
  expect(
    (
      await source.fetch(`/inventory/providers/${provider}`, {
        ...post({ values: { enabled: false } }),
        method: 'PATCH',
      })
    ).status,
  ).toBe(200);
  const download = await source.fetch(exportPath);
  expect(download.status).toBe(200);
  expect(download.headers.get('content-disposition')).toMatch(
    /^attachment;.*\.json"$/,
  );
  expect(download.headers.get('cache-control')).toContain('no-store');
  const payload = await download.text();
  const { data: snapshot } = JSON.parse(payload);
  expect(snapshot).toMatchObject({
    format: 'infra-book-basic-data',
    version: 3,
  });
  expect(Object.keys(snapshot.tables)).toEqual([
    'providers',
    'servers',
    'domains',
    'deployments',
    'dockers',
    'domainServers',
    'dockerDeployments',
    'maintenance',
  ]);
  expect(Object.keys(snapshot.tables.servers[0])).not.toContain('assigneeId');
  expect(snapshot.tables.servers[0].remind).toBe(true);
  expect(snapshot.tables.domains[0].remind).toBe(false);
  expect(snapshot.tables.maintenance).toEqual([{
    ...maintenanceInput, id: maintenanceRecord.id, serverId: server,
    registrarName: source.user.name, registeredAt: maintenanceRecord.registeredAt,
  }]);
  for (const kind of ['providers', 'servers', 'domains', 'deployments', 'dockers'] as const) {
    expect(snapshot.tables[kind][0].createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/u);
  }
  expect(snapshot.reminderPolicy).toEqual(policy);

  const target = await createTestApp(options);
  try {
    const root = await signIn(target, DEFAULT_ADMIN_CREDENTIALS);
    const missingLink = structuredClone(snapshot);
    missingLink.tables.domainServers[0].serverId = randomUUID();
    const invalid = await root.fetch(importPath, post({ data: missingLink }));
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toMatchObject({
      error: { reason: 'DATA_BACKUP_REFERENCE' },
    });

    const key = `${Date.now()}.${randomUUID()}`;
    const importRequest = { ...post(null, key), body: payload };
    const imported = await root.fetch(importPath, importRequest);
    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({
      data: { count: 6, reminderPolicyImported: true },
    });
    const replay = await root.fetch(importPath, importRequest);
    expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
    expect(await replay.json()).toEqual({
      data: { count: 6, reminderPolicyImported: true },
    });
    const importedPolicy = { ...policy, enabled: false };
    expect(await (await root.fetch(policyPath)).json()).toMatchObject({
      data: { ...importedPolicy, receivers: [] },
    });

    expect(
      await (await root.fetch(`/inventory/providers/${provider}`)).json(),
    ).toMatchObject({
      data: { logoUrl: 'https://example.test/logo.png', enabled: false },
    });
    expect(
      await (await root.fetch(`/inventory/servers/${server}`)).json(),
    ).toMatchObject({
      data: {
        provider,
        domains: [domain],
        remind: true,
        assignee: null,
        publicIps: ['192.0.2.51'],
      },
    });
    expect(
      await (await root.fetch(`/inventory/domains/${domain}`)).json(),
    ).toMatchObject({
      data: { registrar: provider, dnsProvider: provider, servers: [server] },
    });
    expect(
      await (await root.fetch(`/inventory/dockers/${docker}`)).json(),
    ).toMatchObject({ data: { server, deployments: [deployment] } });
    expect(await (await root.fetch(maintenance)).json()).toEqual({
      data: [maintenanceRecord], meta: { total: 1 },
    });

    const restored = await (await root.fetch(exportPath)).json();
    expect(restored.data.tables).toEqual(snapshot.tables);
    expect(restored.data.reminderPolicy).toEqual(importedPolicy);

    const anotherProvider = {
      ...snapshot.tables.providers[0],
      id: randomUUID(),
      name: 'Rolled back due to existing rules',
    };
    const conflictingPolicy = {
      ...snapshot,
      reminderPolicy: { ...policy, timezone: 'UTC' },
      tables: {
        providers: [anotherProvider],
        servers: [],
        domains: [],
        deployments: [],
        dockers: [],
        domainServers: [],
        dockerDeployments: [],
        maintenance: [],
      },
    };
    const policyConflict = await root.fetch(
      importPath,
      post({ data: conflictingPolicy }),
    );
    expect(policyConflict.status).toBe(409);
    expect(await policyConflict.json()).toMatchObject({
      error: { reason: 'REMINDER_POLICY_CHANGED' },
    });
    expect(
      (await root.fetch(`/inventory/providers/${anotherProvider.id}`)).status,
    ).toBe(404);
    expect(
      (await (await root.fetch(exportPath)).json()).data.reminderPolicy,
    ).toEqual(importedPolicy);

    const conflict = structuredClone(snapshot);
    conflict.tables.providers = [
      {
        ...conflict.tables.providers[0],
        id: randomUUID(),
        name: 'Would be rolled back',
      },
    ];
    conflict.tables.servers[0].providerId = conflict.tables.providers[0].id;
    conflict.tables.domains[0].registrarId = conflict.tables.providers[0].id;
    conflict.tables.domains[0].dnsProviderId = conflict.tables.providers[0].id;
    const rejected = await root.fetch(importPath, post({ data: conflict }));
    expect(rejected.status).toBe(409);
    expect(await rejected.json()).toMatchObject({
      error: { reason: 'DATA_BACKUP_CONFLICT' },
    });
    expect((await (await root.fetch(exportPath)).json()).data.tables).toEqual(
      snapshot.tables,
    );
  } finally {
    await target.close();
  }
});

test('imports a V2 backup without guessing the creation time or the maintenance outcome and registrar', async ({ testApp }) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const serverId = randomUUID();
  const oldWork = { id: randomUUID(), serverId, performedAt: '2026-11-14', summary: 'Original maintenance', notes: 'Recorded before upgrade' };
  const imported = await root.fetch(importPath, post({ data: {
    format: 'infra-book-basic-data', version: 2, exportedAt: '2026-11-30T00:00:00.000Z', reminderPolicy: null,
    tables: {
      providers: [], domains: [], deployments: [], dockers: [], domainServers: [], dockerDeployments: [], maintenance: [oldWork],
      servers: [{
        id: serverId, updatedAt: '2026-11-20T00:00:00.000Z', name: 'Imported V2 server', providerId: null,
        account: null, instanceId: null, region: null, publicIps: null, privateIps: null, cpu: null,
        memory: null, disk: null, bandwidth: null, os: null, managementUrl: null, openedAt: null,
        expiresAt: null, price: null, enabled: true, remind: false, notes: null,
      }],
    },
  } }));
  expect(imported.status).toBe(200);
  expect(await imported.json()).toEqual({ data: { count: 2, reminderPolicyImported: false } });
  const server = `/inventory/servers/${serverId}`;
  expect(await (await root.fetch(server)).json()).toMatchObject({ data: { createdAt: null, updatedAt: '2026-11-20T00:00:00.000Z' } });
  expect(await (await root.fetch(`${server}/maintenance`)).json()).toEqual({
    data: [{ id: oldWork.id, performedAt: oldWork.performedAt, summary: oldWork.summary, notes: oldWork.notes, result: null, registrar: null, registeredAt: null }],
    meta: { total: 1 },
  });
});

test('imports a legacy V1 backup without modifying existing reminder rules', async ({
  testApp,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const initial = await (await root.fetch(policyPath)).json();
  const { revision } = initial.data;
  const saved = await root.fetch(policyPath, {
    ...post({
      enabled: false,
      timezone: 'UTC',
      rules: { servers: [], domains: [] },
      revision,
    }),
    method: 'PUT',
  });
  expect(saved.status).toBe(200);
  const before = await saved.json();
  const legacy = {
    data: {
      format: 'infra-book-basic-data',
      version: 1,
      exportedAt: '2028-01-01T00:00:00.000Z',
      tables: {
        providers: [],
        servers: [],
        domains: [],
        deployments: [],
        dockers: [],
        domainServers: [],
        dockerDeployments: [],
        maintenance: [],
      },
    },
  };
  const id = randomUUID();
  const domain = {
    id,
    domain: 'legacy.example.test',
    registrarId: null,
    dnsProviderId: null,
    registeredAt: null,
    owner: null,
    expiresAt: null,
    price: null,
    enabled: true,
    notes: null,
    updatedAt: '2028-01-01T00:00:00.000Z',
  };
  const imported = await root.fetch(
    importPath,
    post({
      data: {
        ...legacy.data,
        tables: { ...legacy.data.tables, domains: [domain] },
      },
    }),
  );
  expect(imported.status).toBe(200);
  expect(await imported.json()).toEqual({
    data: { count: 1, reminderPolicyImported: false },
  });
  expect(
    await (await root.fetch(`/inventory/domains/${id}`)).json(),
  ).toMatchObject({
    data: { domain: domain.domain, remind: false },
  });
  expect(await (await root.fetch(policyPath)).json()).toEqual(before);
});

test('does not import reminder-enabled resources into a target already sending reminders', async ({
  testApp,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const { data: portable } = await (await root.fetch(exportPath)).json();
  const initial = await (await root.fetch(policyPath)).json();
  const saved = await root.fetch(policyPath, {
    ...post({
      enabled: true,
      timezone: 'UTC',
      rules: {
        servers: [],
        domains: [{ offsetDays: 0, time: '09:00', channels: ['inbox'] }],
      },
      revision: initial.data.revision,
    }),
    method: 'PUT',
  });
  expect(saved.status).toBe(200);
  const id = randomUUID();
  portable.reminderPolicy = null;
  portable.tables.domains.push({
    id,
    domain: 'dont-send.example.test',
    registrarId: null,
    dnsProviderId: null,
    registeredAt: null,
    owner: null,
    expiresAt: '2028-01-01',
    price: null,
    enabled: true,
    remind: true,
    notes: null,
    createdAt: portable.exportedAt,
    updatedAt: portable.exportedAt,
  });
  const refused = await root.fetch(importPath, post({ data: portable }));
  expect(refused.status).toBe(409);
  expect(await refused.json()).toMatchObject({
    error: { reason: 'DATA_BACKUP_REMINDERS_ACTIVE' },
  });
  expect((await root.fetch(`/inventory/domains/${id}`)).status).toBe(404);
});
