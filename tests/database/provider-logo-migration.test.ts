import { createRequire } from 'node:module';
import path from 'node:path';
import { createDatabaseTest, describeMigration } from '@nocobase/app-testing/server';
import { expect } from 'vitest';
import { paddedProviderThumbnail } from '../fixtures/provider-logo.js';

const require = createRequire(import.meta.url);
const collection = 'infraServiceProviders';
const provider = {
  id: 'ab8aacaa-4a5d-4893-8910-bbcae26c590b',
  name: 'Existing provider',
  website: 'https://provider.example.test/',
  notes: 'Pre-existing notes',
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};
const logoUrl = 'https://cdn.example.test/provider.svg';

const sources = [
  {
    packageName: '@nocobase/app-plugin-authentication',
    directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authentication/package.json')), 'dist/database/migrations'),
  },
  {
    packageName: 't-one',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

const urlMigration = '202611300001_add_provider_logo_url';
const storageMigration = '202611300002_widen_provider_logo_storage';

describeMigration(urlMigration, {
  sources,
  async before({ connection }) {
    await connection.query.insertInto(collection).values(provider).execute();
  },
  async up({ connection, expectCollection }) {
    await expectCollection(collection).toHaveField('logoUrl', { type: 'string', nullable: true, length: 2048 });
    const store = connection.repository(collection);
    const filter = { id: provider.id };
    expect(await store.findOne({ filter })).toMatchObject({
      id: provider.id, name: provider.name, website: provider.website, notes: provider.notes, logoUrl: null,
    });
    await store.updateOne({ filter, values: { logoUrl } });
    expect(await store.findOne({ filter })).toMatchObject({ logoUrl });
  },
  async down({ connection, expectCollection }) {
    await expectCollection(collection).not.toHaveField('logoUrl');
    expect(await connection.repository(collection).findOne({ filter: { id: provider.id } })).toMatchObject({
      id: provider.id, name: provider.name, website: provider.website, notes: provider.notes,
    });
  },
});

const test = createDatabaseTest();

test('widens logo storage without breaking referencing servers and rolls back without losing HTTPS addresses', async ({ database, connection, expectCollection }) => {
  const migrator = database.createMigrator({ sources });
  const store = connection.repository(collection);
  const filter = { id: provider.id };
  const server = { id: '7f98e80c-c216-452f-b9c5-f4ee14b04969', name: 'Existing server', providerId: provider.id, updatedAt: provider.updatedAt };
  await migrator.upTo(urlMigration);
  await connection.query.insertInto(collection).values({ ...provider, logoUrl }).execute();
  await connection.query.insertInto('infraServers').values(server).execute();
  const servers = connection.repository('infraServers');
  const serverFilter = { id: server.id };
  const existingProvider = await store.findOne({ filter });
  const existingServer = await servers.findOne({ filter: serverFilter });
  expect(existingProvider).toMatchObject({ id: provider.id, name: provider.name, logoUrl });
  expect(existingServer).toMatchObject({ id: server.id, providerId: provider.id });

  await migrator.upTo(storageMigration);
  await expectCollection(collection).toHaveField('logoUrl', { type: 'text', nullable: true });
  expect(await store.findOne({ filter })).toEqual(existingProvider);
  expect(await servers.findOne({ filter: serverFilter })).toEqual(existingServer);

  const thumbnail = paddedProviderThumbnail(32_000);
  await store.updateOne({ filter, values: { logoUrl: thumbnail } });
  await expect(migrator.rollback()).rejects.toThrow(/back up and remove or replace uploaded provider logos/i);
  expect(await store.findOne({ filter })).toMatchObject({ logoUrl: thumbnail });
  await expectCollection(collection).toHaveField('logoUrl', { type: 'text', nullable: true });

  await store.updateOne({ filter, values: { logoUrl } });
  await migrator.rollback();
  await expectCollection(collection).toHaveField('logoUrl', { type: 'string', nullable: true, length: 2048 });
  expect(await store.findOne({ filter })).toEqual(existingProvider);
  expect(await servers.findOne({ filter: serverFilter })).toEqual(existingServer);
});
