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
const snapshotFieldTypes = {
  resourceCpuPercent: 'float', resourceMemoryPercent: 'float', resourceRootDiskPercent: 'float',
  resourceReportedAt: 'datetimeTz', resourceExpiresAt: 'datetimeTz',
};
const existingBinding = {
  id: '79c3b150-f67c-425f-a506-77ecaaae0740', serverId: server.id, activeServerId: server.id,
  status: 'active', credentialDigest: 'a'.repeat(64), lifecycleVersion: 1,
  statusChangedAt: '2026-01-01T00:00:00.000Z', inviteExpiresAt: '2026-01-01T00:15:00.000Z',
  lastSeen: '2026-01-01T00:01:00.000Z', version: '1.0.0', effectiveIntervalSeconds: 30,
};
const existingUpdate = {
  id: '96948953-7e35-41a0-b228-0442be37961a', serverId: server.id, bindingId: existingBinding.id,
  status: 'waiting', statusChangedAt: '2026-01-01T00:01:00.000Z', version: '2.0.0', enabled: true,
};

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

describeMigration('202612040001_add_host_agent_resource_snapshot', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values(server).execute();
    await connection.repository('infraHostAgentBindings').createOne({ values: existingBinding });
    await connection.query.insertInto('infraHostAgentTargets').values({ serverId: server.id, bindingId: existingBinding.id }).execute();
    await connection.repository('infraHostAgentUpdates').createOne({ values: existingUpdate });
  },
  async up({ connection, expectCollection }) {
    const collection = expectCollection('infraHostAgentBindings');
    for (const [field, type] of Object.entries(snapshotFieldTypes)) {
      await collection.toHaveField(field, { type, nullable: true });
    }
    const store = connection.repository('infraHostAgentBindings');
    const filter = { id: existingBinding.id };
    expect(await store.findOne({ filter })).toMatchObject({
      ...existingBinding,
      resourceCpuPercent: null, resourceMemoryPercent: null, resourceRootDiskPercent: null,
      resourceReportedAt: null, resourceExpiresAt: null,
    });
    const sample = {
      resourceCpuPercent: 0, resourceMemoryPercent: 21.25, resourceRootDiskPercent: null,
      resourceReportedAt: '2026-01-01T00:02:00.000Z', resourceExpiresAt: '2026-01-01T00:03:30.000Z',
    };
    await store.updateOne({ filter, values: sample });
    expect(await store.findOne({ filter })).toMatchObject(sample);
  },
  async down({ connection, expectCollection }) {
    const collection = expectCollection('infraHostAgentBindings');
    for (const field of Object.keys(snapshotFieldTypes)) await collection.not.toHaveField(field);
    expect(await connection.repository('infraHostAgentBindings').findOne({ filter: { id: existingBinding.id } })).toMatchObject(existingBinding);
    expect(await connection.repository('infraHostAgentTargets').findOne({ filter: { serverId: server.id } })).toMatchObject({ bindingId: existingBinding.id });
    expect(await connection.repository('infraHostAgentUpdates').findOne({ filter: { id: existingUpdate.id } })).toMatchObject(existingUpdate);
  },
});

describeMigration('202612040005_create_host_agent_monitoring', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values(server).execute();
    await connection.repository('infraHostAgentBindings').createOne({ values: existingBinding });
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraHostMonitorSamples').toHaveIndex(['serverId', 'at']);
    const values = { serverId: server.id, bindingId: existingBinding.id, at: 1_700_000_040_000, cpuPercent: 0 };
    await connection.query.insertInto('infraHostMonitorSamples').values(values).execute();
    await expect(connection.query.insertInto('infraHostMonitorSamples').values(values).execute()).rejects.toThrow();
    expect(await connection.query.selectFrom('infraHostMonitorSamples').select(['cpuPercent', 'memoryPercent']).executeTakeFirst()).toEqual({ cpuPercent: 0, memoryPercent: null });
  },
  async down({ connection, expectCollection }) {
    for (const suffix of ['Policies', 'Live', 'Samples', 'Rollups', 'Batches', 'AlertStates', 'Events']) {
      await expectCollection(`infraHostMonitor${suffix}`).not.toExist();
    }
    expect(await connection.repository('infraHostAgentBindings').findOne({ filter: { id: existingBinding.id } })).toMatchObject(existingBinding);
  },
});

describeMigration('202612060001_add_host_agent_inventory_profile', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values(server).execute();
    await connection.repository('infraHostAgentBindings').createOne({ values: existingBinding });
    await connection.query.insertInto('infraHostAgentTargets').values({ serverId: server.id, bindingId: existingBinding.id }).execute();
    await connection.repository('infraHostAgentUpdates').createOne({ values: existingUpdate });
  },
  async up({ connection }) {
    expect(await connection.repository('infraServers').findOne({ filter: { id: server.id } })).toMatchObject({
      id: server.id, name: server.name, agentInventorySync: false, agentNotes: null,
    });
    expect(await connection.repository('infraHostAgentBindings').findOne({ filter: { id: existingBinding.id } })).toMatchObject({
      ...existingBinding, inventoryProfileReportedAt: null,
    });
  },
  async down({ connection, expectCollection }) {
    await expectCollection('infraServers').not.toHaveField('agentInventorySync');
    await expectCollection('infraServers').not.toHaveField('agentNotes');
    await expectCollection('infraHostAgentBindings').not.toHaveField('inventoryProfileReportedAt');
    expect(await connection.repository('infraHostAgentTargets').findOne({ filter: { serverId: server.id } })).toMatchObject({ bindingId: existingBinding.id });
    expect(await connection.repository('infraHostAgentUpdates').findOne({ filter: { id: existingUpdate.id } })).toMatchObject(existingUpdate);
  },
});

const legacyMinute = { serverId: server.id, bindingId: existingBinding.id, at: 1_700_000_040_000,
  cpuPercent: 0, memoryPercent: null, rootDiskPercent: 41 };

describeMigration('202612060003_extend_host_monitoring', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values(server).execute();
    await connection.repository('infraHostAgentBindings').createOne({ values: existingBinding });
    await connection.query.insertInto('infraHostMonitorSamples').values(legacyMinute).execute();
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraHostTelemetrySamples').toHaveField('values', { type: 'json', nullable: false });
    await expectCollection('infraHostTelemetrySamples').toHaveIndex(['bindingId', 'key', 'at']);
    await expectCollection('infraHostTelemetryRollups').toHaveField('metrics', { type: 'json', nullable: false });
    const samples = connection.repository('infraHostTelemetrySamples');
    const { serverId, bindingId, at } = legacyMinute;
    const values = { serverId, bindingId, at, label: 'eth0', key: 'network:0123456789abcdef', values: [0, null, 1024, 0, null, null] };
    await samples.createOne({ values });
    await expect(samples.createOne({ values })).rejects.toThrow();
    const sample = await samples.findOne({ filter: { bindingId, at, key: values.key } });
    expect(sample && { ...sample, at: Number(sample.at) }).toMatchObject(values);
  },
  async down({ connection, expectCollection }) {
    await expectCollection('infraHostTelemetrySamples').not.toExist();
    await expectCollection('infraHostTelemetryRollups').not.toExist();
    const sample = await connection.query.selectFrom('infraHostMonitorSamples').selectAll().executeTakeFirst();
    expect(sample && { ...sample, at: Number(sample.at) }).toMatchObject(legacyMinute);
  },
});

describeMigration('202612060005_add_host_agent_preview_updates', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values(server).execute();
    await connection.repository('infraHostAgentBindings').createOne({ values: existingBinding });
    await connection.query.insertInto('infraHostAgentTargets').values({ serverId: server.id, bindingId: existingBinding.id }).execute();
    await connection.repository('infraHostAgentUpdates').createOne({ values: existingUpdate });
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraHostAgentBindings').toHaveField('previewUpdates', { type: 'boolean', nullable: false });
    expect(await connection.repository('infraHostAgentBindings').findOne({ filter: { id: existingBinding.id } })).toMatchObject({
      ...existingBinding, previewUpdates: false,
    });
  },
  async down({ connection, expectCollection }) {
    await expectCollection('infraHostAgentBindings').not.toHaveField('previewUpdates');
    expect(await connection.repository('infraHostAgentTargets').findOne({ filter: { serverId: server.id } })).toMatchObject({ bindingId: existingBinding.id });
    expect(await connection.repository('infraHostAgentUpdates').findOne({ filter: { id: existingUpdate.id } })).toMatchObject(existingUpdate);
  },
});

describeMigration('202612060010_agent_management_defaults', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServers').values(server).execute();
    await connection.repository('infraHostAgentBindings').createOne({ values: existingBinding });
    await connection.query.insertInto('infraHostAgentTargets').values({ serverId: server.id, bindingId: existingBinding.id, revision: 3, intervalSeconds: 45 }).execute();
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraAgentDefaults').toHaveField('hostRetention', { type: 'json', nullable: false });
    await expectCollection('infraHostMonitorAlertStates').toHaveField('checkStartedAt', { type: 'bigInt', nullable: true });
    expect(await connection.repository('infraHostAgentTargets').findOne({ filter: { serverId: server.id } })).toMatchObject({ bindingId: existingBinding.id, revision: 3, intervalSeconds: 45, manualUpdate: null });
  },
  async down({ connection, expectCollection }) {
    await expectCollection('infraHostAgentTargets').not.toHaveField('manualUpdate');
    await expectCollection('infraHostMonitorAlertStates').not.toHaveField('checkStartedAt');
    expect(await connection.repository('infraHostAgentTargets').findOne({ filter: { serverId: server.id } })).toMatchObject({ bindingId: existingBinding.id, revision: 3, intervalSeconds: 45 });
  },
});
