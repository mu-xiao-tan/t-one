import { createRequire } from 'node:module';
import path from 'node:path';
import { describeMigration } from '@nocobase/app-testing/server';
import { expect } from 'vitest';

const require = createRequire(import.meta.url);
const sources = [
  { packageName: '@nocobase/app-plugin-authentication', directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authentication/package.json')), 'dist/database/migrations') },
  { packageName: 't-one', directory: path.resolve(import.meta.dirname, '../../database/main/migrations') },
];
const serverId = '7f98e80c-c216-452f-b9c5-f4ee14b04969';
const existingPolicy = { serverId, revision: 2, processNames: ['nginx'], probeUrls: [], thresholds: { cpu: null, memory: null, disk: null }, notify: false };
const checkId = '79c3b150-f67c-425f-a506-77ecaaae0740';
const assignmentId = '39ca47a9-4d26-4b59-9f53-b1a693e88464';

// 新结构的升级／回退都不改动旧的每设备监测配置。
describeMigration('202612060002_create_agent_checks', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values({ id: serverId, name: 'Existing server', updatedAt: new Date('2026-01-01T00:00:00Z') }).execute();
    await connection.repository('infraHostMonitorPolicies').createOne({ values: existingPolicy });
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraAgentChecks').toHaveField('target', { type: 'json', nullable: false });
    await expectCollection('infraAgentCheckAssignments').toHaveIndex(['checkId', 'serverId'], { unique: true });
    await expectCollection('infraAgentCheckAssignments').toHaveIndex(['serverId', 'slot'], { unique: true });
    await expectCollection('infraAgentCheckResults').toHaveIndex(['assignmentId', 'bindingId', 'observationId'], { unique: true });
    await expectCollection('infraAgentCheckResults').toHaveIndex(['assignmentId', 'receivedAt', 'id']);
    const target = { kind: 'process', name: 'nginx' };
    await connection.repository('infraAgentChecks').createOne({ values: { id: checkId, label: 'Application process', target, intervalSeconds: 60, timeoutSeconds: 4, enabled: true, revision: 1 } });
    await connection.query.insertInto('infraAgentCheckAssignments').values({ id: assignmentId, checkId, serverId, revision: 1, slot: 0 }).execute();
    expect(await connection.repository('infraAgentChecks').findOne({ filter: { id: checkId } })).toMatchObject({ target });
    await connection.query.deleteFrom('infraAgentChecks').where('id', '=', checkId).execute();
    expect(await connection.query.selectFrom('infraAgentCheckAssignments').where('id', '=', assignmentId).exists()).toBe(false);
    expect(await connection.repository('infraHostMonitorPolicies').findOne({ filter: { serverId } })).toMatchObject(existingPolicy);
  },
  async down({ connection, expectCollection }) {
    for (const name of ['infraAgentChecks', 'infraAgentCheckAssignments', 'infraAgentCheckResults']) await expectCollection(name).not.toExist();
    expect(await connection.repository('infraHostMonitorPolicies').findOne({ filter: { serverId } })).toMatchObject(existingPolicy);
  },
});

describeMigration('202612060013_create_agent_check_buckets', {
  sources,
  async up({ connection, expectCollection }) {
    await expectCollection('infraAgentCheckBuckets').toHaveIndex(['assignmentId', 'bindingId', 'revision', 'bucketSeconds', 'at'], { unique: true });
    await expectCollection('infraAgentCheckBuckets').toHaveIndex(['bucketSeconds', 'at']);
    await expectCollection('infraAgentCheckBuckets').toHaveIndex(['endsAt']);
    expect(await connection.query.selectFrom('infraAgentCheckBuckets').exists()).toBe(false);
  },
  async down({ expectCollection }) {
    await expectCollection('infraAgentCheckBuckets').not.toExist();
  },
});

describeMigration('202612060014_agent_check_retirement', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values({ id: serverId, name: 'Existing server', updatedAt: new Date('2026-01-01T00:00:00Z') }).execute();
    await connection.repository('infraHostMonitorPolicies').createOne({ values: existingPolicy });
    await connection.repository('infraAgentChecks').createOne({ values: { id: checkId, label: 'Process', target: { kind: 'process', name: 'nginx' },
      intervalSeconds: 60, timeoutSeconds: 4, enabled: true, revision: 1 } });
    await connection.query.insertInto('infraAgentCheckAssignments').values({ id: assignmentId, checkId, serverId, revision: 1, slot: 0 }).execute();
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraAgentCheckAssignments').toHaveField('notify', { type: 'boolean', nullable: false });
    await expectCollection('infraAgentCheckAssignments').toHaveIndex(['latestId']);
    await expectCollection('infraAgentCheckResults').toHaveIndex(['receivedAt']);
    const assignment = await connection.repository('infraAgentCheckAssignments').findOne({ filter: { id: assignmentId } });
    expect(assignment).toMatchObject({ notify: false, retiredLegacyKey: null, retiredLegacyAt: null });
    expect(await connection.repository('infraHostMonitorPolicies').findOne({ filter: { serverId } })).toMatchObject(existingPolicy);
  },
  async down({ connection }) {
    expect(await connection.query.selectFrom('infraAgentCheckAssignments').where('id', '=', assignmentId).exists()).toBe(true);
    expect(await connection.repository('infraHostMonitorPolicies').findOne({ filter: { serverId } })).toMatchObject(existingPolicy);
  },
});
