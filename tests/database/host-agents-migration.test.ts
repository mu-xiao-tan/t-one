import { createRequire } from 'node:module';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

const require = createRequire(import.meta.url);
const server = {
  id: '7f98e80c-c216-452f-b9c5-f4ee14b04969',
  name: 'Existing server',
  updatedAt: new Date('2026-01-01T00:00:00Z'),
};
const sources = [
  {
    packageName: '@nocobase/app-plugin-authentication',
    directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authentication/package.json')), 'dist/database/migrations'),
  },
  { packageName: 't-one', directory: path.resolve(import.meta.dirname, '../../database/main/migrations') },
];
const collections = ['infraHostAgentTargets', 'infraHostAgentBindings', 'infraHostAgentUpdates', 'infraHostAgentWaves', 'infraHostAgentAudit', 'lifecycleTransitions', 'lifecycleEffectRuns'];

describeMigration('202612020001_create_host_agents', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values(server).execute();
  },
  async up({ connection, expectCollection }) {
    const record = await connection.repository('infraServers').findOne({ filter: { id: server.id } });
    expect(record).toMatchObject({ id: server.id, name: server.name });
    await expectCollection('infraHostAgentBindings').toHaveIndex(['activeServerId'], { unique: true });
    await expectCollection('infraHostAgentBindings').toHaveIndex(['credentialDigest'], { unique: true });
    await connection.query.insertInto('infraHostAgentTargets').values({ serverId: server.id }).execute();
    expect(await connection.repository('infraHostAgentTargets').findOne({ filter: { serverId: server.id } })).toMatchObject({ serverId: server.id, revision: 0 });
  },
  async down({ connection, expectCollection }) {
    for (const collection of collections) await expectCollection(collection).not.toExist();
    expect(await connection.repository('infraServers').findOne({ filter: { id: server.id } })).toMatchObject({ id: server.id, name: server.name });
  },
});
