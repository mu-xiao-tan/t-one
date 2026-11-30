import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import file from '@nocobase/app-plugin-file/server';
import { userManagementServiceToken } from '@nocobase/app-plugin-users/server/tokens';
import { defineStandaloneServer } from '@nocobase/app-server/node';
import { defineServerPlugins } from '@nocobase/app-server/plugins';
import {
  resolveAppRuntime,
  startApplicationInScope,
} from '@nocobase/app-server/runtime';
import { createAppTest } from '@nocobase/app-testing/server';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { expect } from 'vitest';
import { createApp } from '../../server/app.js';
import appRuntime from '../../server/runtime.js';
import { createStandaloneServer } from '../../server/standalone.js';

const config = {
  app: { publicOrigin: 'http://localhost' },
  auth: { secret: 'test-platform-settings-isolated-credentials' },
};
const test = createAppTest({ createServer: createStandaloneServer, config });

function write(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: {
      'content-type': 'application/json',
      'idempotency-key': `${Date.now()}.${randomUUID()}`,
      origin: 'http://localhost',
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  };
}

function grant(type: string, id: string, ...actions: string[]): PermissionGrant {
  return { resource: { type, id }, actions: actions.map((action) => ({ action })) };
}

async function expectStatus(response: Response, status: number, path: string) {
  if (response.status !== status) {
    throw new Error(`${path}: expected HTTP ${status}, got ${response.status}: ${await response.text()}`);
  }
}

const legacyPlatformGrants = [
  grant('settings', 'foundation.plugins', 'read'),
  grant('page', 'database-explorer', 'access'),
  grant('settings', 'authentication.settings', 'read'),
  grant('settings', 'notification', 'read', 'manage'),
];

const platformReads = [
  '/foundation/plugins',
  '/databaseExplorer/connections',
  '/authentication/settings',
  '/notifications/channels',
  '/notifications/kinds',
  '/notifications/deliveries',
  '/notifications/logs',
];

test('requires ROOT on platform APIs without changing application or personal grants', async ({
  app,
  request,
  testApp,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const users = app.container.resolve(userManagementServiceToken);
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const password = randomUUID();
  const role = 'application-admin';
  await sets.create({
    key: role,
    title: 'System Administrator', // An application role title does not confer ROOT.
    grants: [
      ...legacyPlatformGrants,
      grant('settings', '*', 'read', 'manage', 'update', 'assign', 'check'),
      grant('page', '*', 'access'),
      grant('user', '*', 'read'),
      grant('settings', 'infraBook.inventoryReminders', 'read'),
      grant('settings', 'scheduler.schedules', 'read'),
    ],
  });
  for (const [username, roles] of [
    ['settingsdelegate', [role]],
    ['settingsmember', []],
  ] as const) {
    await users.create({
      name: username,
      username,
      email: `${username}@example.test`,
      password,
      roleScopes: { app: [...roles] },
    });
  }
  const delegate = await signIn(testApp, { username: 'settingsdelegate', password });
  const member = await signIn(testApp, { username: 'settingsmember', password });

  for (const path of platformReads) {
    await expectStatus(await request(path), 401, path);
    await expectStatus(await member.fetch(path), 403, path);
    await expectStatus(await delegate.fetch(path), 403, path);
    await expectStatus(await root.fetch(path), 200, path);
  }
  // No external notification is sent: a missing channel must reach native
  // validation for ROOT, not for a delegated role with the legacy manage grant.
  const testChannel = '/notifications/channels/nonexistent-test-channel/test';
  await expectStatus(await delegate.fetch(testChannel, write('POST')), 403, testChannel);
  const missing = await root.fetch(testChannel, write('POST'));
  await expectStatus(missing, 404, testChannel);
  expect(await missing.json()).toMatchObject({
    error: { reason: 'NOTIFICATION_CHANNEL_NOT_FOUND' },
  });

  const snapshot = await delegate.fetch('/authorization/permissions');
  await expectStatus(snapshot, 200, 'delegated permission snapshot');
  const { data } = await snapshot.json();
  expect(data).toMatchObject({
    unrestricted: false,
    permissions: expect.arrayContaining([
      expect.objectContaining({ resource: { type: 'user', id: '*' } }),
      expect.objectContaining({ resource: { type: 'settings', id: 'infraBook.inventoryReminders' } }),
      expect.objectContaining({ resource: { type: 'settings', id: 'scheduler.schedules' } }),
    ]),
  });
  for (const { resource } of legacyPlatformGrants) {
    expect(data.permissions).not.toContainEqual(expect.objectContaining({ resource }));
  }
  const stored = await root.fetch(`/authorization/permissionSets/${role}`);
  await expectStatus(stored, 200, 'stored legacy grants');
  expect((await stored.json()).data.grants).toEqual(expect.arrayContaining(legacyPlatformGrants));

  for (const path of ['/users', '/inventoryReminders/policy', '/scheduler/schedules']) {
    await expectStatus(await delegate.fetch(path), 200, path);
    await expectStatus(await member.fetch(path), 403, path);
  }
  for (const path of [
    '/users/me/preferences',
    '/authentication/providers',
    '/notifications/preferences',
    '/notificationInApp/messages',
  ]) {
    await expectStatus(await member.fetch(path), 200, path);
  }
  await expectStatus(await root.fetch('/file/storage'), 404, 'File is not registered in T-One');
});

test('protects ROOT account and grant changes while delegated access can still be assigned', async ({
  app,
  request,
  testApp,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const users = app.container.resolve(userManagementServiceToken);
  const sets = app.container.resolve(authorizationToken).permissionSets;
  const readerRole = 'settings-user-reader';
  const delegatorRole = 'settings-role-delegator';
  await sets.create({ key: readerRole, grants: [grant('user', '*', 'read')] });
  await sets.create({
    key: delegatorRole,
    grants: [
      grant('settings', 'authorization.permission-sets', 'assign', 'update', 'delete'),
      grant('user', '*', 'read', 'assign-role', 'update', 'reset-password', 'disable'),
    ],
  });
  const password = randomUUID();
  const delegate = await users.create({
    name: 'Role delegate',
    username: 'roledelegate',
    email: 'roledelegate@example.test',
    password,
    roleScopes: { app: [delegatorRole] },
  });
  const recipient = await users.create({
    name: 'Role recipient',
    username: 'rolerecipient',
    email: 'rolerecipient@example.test',
    password,
    roleScopes: { app: [] },
  });
  const manager = await signIn(testApp, { username: delegate.username!, password });
  const member = await signIn(testApp, { username: recipient.username!, password });
  const rootRole = '/authorization/permissionSets/root';
  const rootAssignments = `${rootRole}/assignments`;
  const assign = write('POST', { subject: { type: 'user', id: recipient.id } });
  await expectStatus(await request(rootAssignments, assign), 401, rootAssignments);
  await expectStatus(await manager.fetch(rootAssignments, assign), 403, rootAssignments);
  const encodedAssignments = '/authorization/permissionSets/%72oot/assignments';
  await expectStatus(await manager.fetch(encodedAssignments, assign), 403, encodedAssignments);
  await expectStatus(await manager.fetch(rootRole, write('PATCH', { title: 'Changed' })), 403, rootRole);
  await expectStatus(await manager.fetch(rootRole, write('DELETE')), 403, rootRole);

  const rootUser = `/users/${root.user.id}`;
  await expectStatus(await manager.fetch(rootUser, write('PATCH', { email: 'changed@example.test' })), 403, rootUser);
  const resetPassword = `${rootUser}/resetPassword`;
  await expectStatus(await manager.fetch(resetPassword, write('POST', { password })), 403, resetPassword);

  const userRoleScope = `/users/${recipient.id}/roleScopes/app`;
  const forbiddenRole = await manager.fetch(userRoleScope, write('PUT', { value: ['root'] }));
  await expectStatus(forbiddenRole, 400, userRoleScope);
  expect(await forbiddenRole.json()).toMatchObject({ error: { reason: 'PROTECTED_ROLE_ASSIGNMENT' } });

  const addRoot = await root.fetch(rootAssignments, assign);
  await expectStatus(addRoot, 201, rootAssignments);
  const { data: { id: rootAssignment } } = await addRoot.json();
  const revokeRoot = `${rootAssignments}/${encodeURIComponent(rootAssignment)}`;
  await expectStatus(await manager.fetch(revokeRoot, write('DELETE')), 403, revokeRoot);
  const disable = `/users/${recipient.id}/disable`;
  await expectStatus(await manager.fetch(disable, write('POST')), 403, disable);
  await expectStatus(await member.fetch('/foundation/plugins'), 200, 'recipient with ROOT');
  await expectStatus(await root.fetch(revokeRoot, write('DELETE')), 204, revokeRoot);
  await expectStatus(await member.fetch('/foundation/plugins'), 403, 'recipient after ROOT is revoked');

  const appAssignments = `/authorization/permissionSets/${readerRole}/assignments`;
  const addAppRole = await manager.fetch(appAssignments, assign);
  await expectStatus(addAppRole, 201, appAssignments);
  const { data: { id: appAssignment } } = await addAppRole.json();
  await expectStatus(await member.fetch('/users'), 200, 'recipient with delegated user read');
  const revokeAppRole = `${appAssignments}/${encodeURIComponent(appAssignment)}`;
  await expectStatus(await manager.fetch(revokeAppRole, write('DELETE')), 204, revokeAppRole);
  await expectStatus(await member.fetch('/users'), 403, 'recipient after user read is revoked');
  await expectStatus(await manager.fetch(userRoleScope, write('PUT', { value: [readerRole] })), 200, userRoleScope);
  await expectStatus(await member.fetch('/users'), 200, 'recipient with role scope assignment');
  await expectStatus(await member.fetch('/foundation/plugins'), 403, 'recipient with only the application grant');
});

// Exercise the same application runtime with a test-only plugin selection. The
// production registration stays untouched.
const withFileWithoutExplorer = {
  ...appRuntime,
  plugins: defineServerPlugins([
    ...appRuntime.plugins.plugins.filter(
      ({ packageName }) => packageName !== '@nocobase/app-plugin-database-explorer',
    ),
    file,
  ]),
};
const optionalPluginsTest = createAppTest({
  config,
  createServer: defineStandaloneServer({
    rootDir: fileURLToPath(new URL('../..', import.meta.url)),
    appRuntime: withFileWithoutExplorer,
    async createServer(scope) {
      const runtime = await resolveAppRuntime(withFileWithoutExplorer, scope);
      return startApplicationInScope(scope, createApp(runtime));
    },
  }).create,
});

// createAppTest supplies a separate Vitest fixture for the alternate plugin composition.
/* eslint-disable vitest/no-standalone-expect */
optionalPluginsTest('guards file storage when registered and drops the unregistered explorer API', async ({
  app,
  request,
  testApp,
}) => {
  const root = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const role = 'legacy-file-storage-manager';
  await app.container.resolve(authorizationToken).permissionSets.create({
    key: role,
    grants: [
      grant('page', 'file-storage', 'access'),
      grant('settings', 'file-storage', 'check'),
    ],
  });
  const password = randomUUID();
  const username = 'filestorageoperator';
  await app.container.resolve(userManagementServiceToken).create({
    name: 'File storage operator',
    username,
    email: `${username}@example.test`,
    password,
    roleScopes: { app: [role] },
  });
  const delegate = await signIn(testApp, { username, password });
  const storage = '/file/storage';
  await expectStatus(await request(storage), 401, storage);
  await expectStatus(await delegate.fetch(storage), 403, storage);
  const info = await root.fetch(storage);
  await expectStatus(info, 200, storage);
  expect(await info.json()).toMatchObject({ data: { canCheck: true } });

  const check = '/file/disks/nonexistent-test-disk/check';
  await expectStatus(await delegate.fetch(check, write('POST')), 403, check);
  const missing = await root.fetch(check, write('POST'));
  await expectStatus(missing, 404, check);
  expect(await missing.json()).toMatchObject({ error: { reason: 'DISK_NOT_FOUND' } });
  await expectStatus(await root.fetch('/databaseExplorer/connections'), 404, 'Explorer unregistered');
  await expectStatus(await root.fetch('/foundation/plugins'), 200, 'Foundation remains registered');
});
/* eslint-enable vitest/no-standalone-expect */
