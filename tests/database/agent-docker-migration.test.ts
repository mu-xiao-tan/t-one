import { createRequire } from 'node:module';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

const require = createRequire(import.meta.url);
const collections = ['infraAgentDockerSnapshots', 'infraAgentDockerPolicies', 'infraAgentDockerPolicyAudit', 'infraAgentDockerJobs'];
const serverId = '79c3b150-f67c-425f-a506-77ecaaae0740';
const at = '2026-01-01T00:00:00.000Z';

describeMigration('202612060004_create_agent_docker_operations', {
  sources: [
    { packageName: '@nocobase/app-plugin-authentication', directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authentication/package.json')), 'dist/database/migrations') },
    { packageName: 't-one', directory: path.resolve(import.meta.dirname, '../../database/main/migrations') },
  ],
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values({ id: serverId, name: 'Migration fixture', updatedAt: new Date(at) }).execute();
    await connection.query.insertInto('lifecycleTransitions').values({ lifecycle: 'hostAgentUpdate', recordId: serverId,
      transition: 'update', from: 'waiting', to: 'updating', actorId: 'test', input: '{}', at, version: 1, requestKey: 'host-update' }).execute();
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraAgentDockerJobs').toHaveIndex(['serverId', 'bindingId', 'target', 'sourceId', 'digest']);
    await expectCollection('infraAgentDockerSnapshots').toHaveField('containers', { type: 'json', nullable: false });
    await connection.repository('infraAgentDockerSnapshots').createOne({ values: { serverId, bindingId: serverId, availability: 'available',
      containers: [], truncated: false, observedAt: at, revision: 0 } });
    expect(await connection.repository('infraAgentDockerSnapshots').findOne({ filter: { serverId } })).toMatchObject({ containers: [], truncated: false });
    await connection.query.insertInto('lifecycleTransitions').values({ lifecycle: 'agentDockerUpdate', recordId: serverId,
      transition: 'claim', from: 'waiting', to: 'updating', actorId: 'test', input: '{}', at, version: 1, requestKey: 'docker-update' }).execute();
  },
  async down({ connection, expectCollection }) {
    for (const name of collections) await expectCollection(name).not.toExist();
    expect(await connection.query.selectFrom('lifecycleTransitions').select(['lifecycle', 'requestKey']).execute()).toEqual([
      { lifecycle: 'hostAgentUpdate', requestKey: 'host-update' },
    ]);
    expect(await connection.repository('infraServers').exists({ filter: { id: serverId } })).toBe(true);
  },
});
