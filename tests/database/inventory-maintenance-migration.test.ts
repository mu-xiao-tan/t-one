import { createRequire } from 'node:module';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

const require = createRequire(import.meta.url);
const collection = 'infraServerMaintenance';
const legacy = {
  id: '59738176-962c-436b-b156-5c1d67193988',
  serverId: '7f98e80c-c216-452f-b9c5-f4ee14b04969',
  performedAt: '2026-11-14',
  summary: 'Replaced a fan',
  notes: 'Recorded before the upgrade',
};
const structured = {
  ...legacy,
  id: '59738176-962c-436b-b156-5c1d67193989',
  result: 'failure',
  registrarId: 'recording-user',
  registrarName: 'Maintenance operator',
  registeredAt: '2026-11-16T10:25:30.000Z',
};

describeMigration('202612040002_extend_server_maintenance_records', {
  sources: [
    {
      packageName: '@nocobase/app-plugin-authentication',
      directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authentication/package.json')), 'dist/database/migrations'),
    },
    { packageName: 't-one', directory: path.resolve(import.meta.dirname, '../../database/main/migrations') },
  ],
  async before({ connection }) {
    await connection.repository('infraServers').createOne({ values: {
      id: legacy.serverId, name: 'Existing server', updatedAt: '2026-11-15T00:00:00.000Z',
    } });
    await connection.repository(collection).createOne({ values: legacy });
  },
  async up({ connection, expectCollection }) {
    const definition = expectCollection(collection);
    await definition.toHaveField('result', { type: 'string', length: 16, nullable: true });
    await definition.toHaveField('registrarId', { type: 'string', length: 64, nullable: true });
    await definition.toHaveField('registrarName', { type: 'string', length: 255, nullable: true });
    await definition.toHaveField('registeredAt', { type: 'datetimeTz', nullable: true });
    await definition.toHaveIndex(['serverId', 'performedAt', 'id']);
    const store = connection.repository(collection);
    expect(await store.findOne({ filter: { id: legacy.id } })).toEqual({
      ...legacy, result: null, registrarId: null, registrarName: null, registeredAt: null,
    });
    const filter = { id: structured.id };
    await store.upsertOne({ filter, create: structured, update: {
      result: structured.result, registrarId: structured.registrarId,
      registrarName: structured.registrarName, registeredAt: structured.registeredAt,
    } });
    expect(await store.findOne({ filter })).toEqual(structured);
  },
  async down({ connection, expectCollection }) {
    for (const field of ['result', 'registrarId', 'registrarName', 'registeredAt']) {
      await expectCollection(collection).not.toHaveField(field);
    }
    const store = connection.repository(collection);
    expect(await store.findOne({ filter: { id: legacy.id } })).toEqual(legacy);
    expect(await store.findOne({ filter: { id: structured.id } })).toEqual({ ...legacy, id: structured.id });
  },
});
