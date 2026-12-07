import { createRequire } from 'node:module';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import type { QueryAdapter } from '@nocobase/db';
import { expect } from 'vitest';

const require = createRequire(import.meta.url);
const history = 'infraAgentDockerHistory';
const bindingId = '79c3b150-f67c-425f-a506-77ecaaae0740';
const serverId = 'f8a6e85c-fa25-48c7-b7ab-a73776cccf5e';
const at = new Date('2026-01-01T00:00:00Z');
const projectKey = Buffer.from('compose:demo').toString('hex');

async function preserveSnapshot(connection: { query: QueryAdapter }) {
  expect(await connection.query.selectFrom('infraAgentDockerSnapshots').select(['bindingId', 'availability']).execute()).toEqual([
    { bindingId, availability: 'unavailable' },
  ]);
}

describeMigration('202612070001_create_agent_docker_history', {
  sources: [
    { packageName: '@nocobase/app-plugin-authentication', directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authentication/package.json')), 'dist/database/migrations') },
    { packageName: 't-one', directory: path.resolve(import.meta.dirname, '../../database/main/migrations') },
  ],
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values({ id: serverId, name: 'Existing Docker device', updatedAt: at }).execute();
    await connection.query.insertInto('infraHostAgentBindings').values({ id: bindingId, serverId, status: 'revoked', inviteExpiresAt: at,
      statusChangedAt: at }).execute();
    await connection.repository('infraAgentDockerSnapshots').createOne({ values: { serverId, bindingId, availability: 'unavailable',
      containers: [], truncated: false, observedAt: at.toISOString(), revision: 0 } });
  },
  async up({ connection, expectCollection }) {
    await expectCollection(history).toHaveIndex(['bindingId', 'projectKey', 'at']);
    await expectCollection(history).toHaveIndex(['spanSeconds', 'rollupAt', 'id']);
    await expectCollection(history).toHaveIndex(['endsAt']);
    expect(await connection.query.selectFrom(history).exists()).toBe(false);
    await connection.query.insertInto(history).values({ bindingId, projectKey, at: +at, endsAt: +at + 1, spanSeconds: 0,
      rollupAt: +at, runningSum: 0, runningCount: 0, runningMin: null, runningMax: null,
      stoppedSum: 0, stoppedCount: 0, stoppedMin: null, stoppedMax: null,
      unhealthySum: 0, unhealthyCount: 1, unhealthyMin: 0, unhealthyMax: 0 }).execute();
    expect(await connection.query.selectFrom(history).select(['projectKey', 'runningMin', 'unhealthyMin']).execute()).toEqual([
      { projectKey, runningMin: null, unhealthyMin: 0 },
    ]);
    await preserveSnapshot(connection);
  },
  async down({ connection, expectCollection }) {
    await expectCollection(history).not.toExist();
    await preserveSnapshot(connection);
    expect(await connection.query.selectFrom('infraHostAgentBindings').where('id', '=', bindingId).exists()).toBe(true);
  },
});
