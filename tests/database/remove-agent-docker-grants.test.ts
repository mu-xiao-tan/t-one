import { createRequire } from 'node:module';
import path from 'node:path';
import { createDatabaseTest } from '@nocobase/app-testing/server';
import { createSeeder } from '@nocobase/db';
import { expect } from 'vitest';

const require = createRequire(import.meta.url);
const grantsTable = 'authorizationPermissionSets';
const seed = '202612080001_remove_agent_docker_grants';
const test = createDatabaseTest({ migrations: [{
  packageName: '@nocobase/app-plugin-authorization',
  directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authorization/package.json')), 'dist/database/migrations'),
}] });

test('revokes only retired Agent Docker grants from existing roles', async ({ connection }) => {
  const at = new Date('2026-12-07T00:00:00.000Z');
  const docker = { resource: { type: 'composite', id: 'infraBook.agentDocker' }, actions: [{ action: 'update' }] };
  const manual = { resource: { type: 'composite', id: 'infraBook.dockers' }, actions: [{ action: 'update' }] };
  const oldRevision = '5e75362a-bac5-4b92-8b15-7723cc2f98d0';
  await connection.query.insertInto(grantsTable).values([
    { id: 'mixed', key: 'mixed', grants: JSON.stringify([docker, manual]), revision: oldRevision, createdAt: at, updatedAt: at },
    { id: 'untouched', key: 'untouched', grants: JSON.stringify([manual]), revision: oldRevision, createdAt: at, updatedAt: at },
  ]).execute();
  const assigned = { id: 'assigned', subjectType: 'user', subjectId: 'user-1', permissionSetKey: 'mixed' };
  await connection.query.insertInto('authorizationPermissionSetAssignments').values({ ...assigned, createdAt: at, updatedAt: at }).execute();

  await createSeeder({
    database: { connection: () => connection },
    packageName: 't-one',
    directory: path.resolve(import.meta.dirname, '../../database/main/seeds'),
    taskFilter: ({ name }) => name === seed,
  }).run();

  const rows = await connection.query.selectFrom(grantsTable)
    .select(['key', 'grants', 'revision']).orderBy('key').execute<{ key: string; grants: unknown; revision: string }>();
  const decoded = rows.map((row) => {
    let grants = row.grants;
    while (typeof grants === 'string') grants = JSON.parse(grants) as unknown;
    return { ...row, grants };
  });
  expect(decoded).toEqual([
    { key: 'mixed', grants: [manual], revision: expect.any(String) },
    { key: 'untouched', grants: [manual], revision: oldRevision },
  ]);
  expect(decoded[0]?.revision).not.toBe(oldRevision);
  expect(await connection.query.selectFrom('authorizationPermissionSetAssignments')
    .select(['id', 'subjectType', 'subjectId', 'permissionSetKey']).execute()).toEqual([assigned]);
});
