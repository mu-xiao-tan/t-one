import { defineMigration, type CollectionDefinitionBuilder } from '@nocobase/db';

function id(table: CollectionDefinitionBuilder, name = 'id') {
  return table.string(name, { length: 36 });
}

function lifecycle(table: CollectionDefinitionBuilder) {
  table.string('status', { length: 32 }).notNull();
  table.datetimeTz('statusChangedAt').notNull();
  table.integer('lifecycleVersion').notNull().defaultTo(0);
  table.string('lifecycleDefinition', { length: 80 }).nullable();
  table.index(['status', 'statusChangedAt']);
}

export default defineMigration({
  name: '202612020001_create_host_agents',
  async up({ builder }) {
    await builder.createCollection('infraHostAgentTargets', (table) => {
      id(table, 'serverId').notNull().primary();
      table.foreignKey('serverId', { references: { collection: 'infraServers', fields: ['id'] }, onDelete: 'cascade' });
      id(table, 'bindingId').nullable();
      id(table, 'updateId').nullable();
      table.integer('revision').notNull().defaultTo(0);
      table.integer('intervalSeconds').nullable();
      table.integer('mutationVersion').notNull().defaultTo(0);
    });
    await builder.createCollection('infraHostAgentBindings', (table) => {
      id(table).notNull().primary();
      id(table, 'serverId').notNull();
      // Only active identities reference the live inventory row. Revoking frees it for deletion, not reenrollment.
      id(table, 'activeServerId').nullable().unique();
      table.foreignKey('activeServerId', { references: { collection: 'infraServers', fields: ['id'] }, onDelete: 'restrict' });
      table.string('inviteDigest', { length: 64 }).nullable().unique();
      table.datetimeTz('inviteExpiresAt').notNull();
      table.string('credentialDigest', { length: 64 }).nullable().unique();
      table.datetimeTz('lastSeen').nullable();
      table.string('version', { length: 64 }).nullable();
      table.string('os', { length: 24 }).nullable();
      table.string('arch', { length: 24 }).nullable();
      table.string('build', { length: 40 }).nullable();
      table.integer('appliedRevision').nullable();
      table.integer('effectiveIntervalSeconds').nullable();
      lifecycle(table);
      table.index('serverId');
    });
    await builder.createCollection('infraHostAgentUpdates', (table) => {
      id(table).notNull().primary();
      id(table, 'serverId').notNull();
      id(table, 'bindingId').notNull();
      table.foreignKey('bindingId', { references: { collection: 'infraHostAgentBindings', fields: ['id'] } });
      table.string('version', { length: 64 }).notNull();
      table.boolean('enabled').notNull();
      id(table, 'waveId').nullable().index();
      lifecycle(table);
      table.index(['serverId', 'bindingId']);
    });
    await builder.createCollection('infraHostAgentWaves', (table) => {
      id(table).notNull().primary();
      table.json('serverIds').notNull();
      table.string('version', { length: 64 }).nullable();
      table.string('actorId', { length: 100 }).notNull();
      table.datetimeTz('createdAt').notNull();
    });
    await builder.createCollection('infraHostAgentAudit', (table) => {
      table.bigInt('id').primary().autoIncrement();
      id(table, 'serverId').notNull();
      id(table, 'recordId').nullable();
      table.string('kind', { length: 16 }).notNull();
      table.string('action', { length: 24 }).notNull();
      table.string('from', { length: 32 }).nullable();
      table.string('to', { length: 32 }).nullable();
      table.string('actorId', { length: 100 }).notNull();
      id(table, 'waveId').nullable().index();
      table.datetimeTz('at').notNull();
      table.string('version', { length: 64 }).nullable();
      table.integer('revision').nullable();
      table.integer('intervalSeconds').nullable();
      table.unique(['serverId', 'revision']);
      table.index(['serverId', 'id']);
    });
    await builder.createCollection('lifecycleTransitions', (table) => {
      table.bigInt('id').primary().autoIncrement();
      table.string('lifecycle', { length: 80 }).notNull();
      table.string('recordId', { length: 64 }).notNull();
      table.string('transition', { length: 80 }).notNull();
      table.string('from', { length: 32 }).nullable();
      table.string('to', { length: 32 }).notNull();
      table.string('actorId', { length: 100 }).notNull();
      table.json('input').notNull();
      table.datetimeTz('at').notNull();
      table.integer('version').notNull();
      table.string('requestId', { length: 128 }).nullable();
      table.string('requestKey', { length: 128 }).notNull();
      table.unique(['lifecycle', 'recordId', 'version']);
      table.unique(['lifecycle', 'recordId', 'requestKey']);
      table.index(['lifecycle', 'recordId', 'id']);
    });
    await builder.createCollection('lifecycleEffectRuns', (table) => {
      table.bigInt('id').primary().autoIncrement();
      table.bigInt('transitionId').notNull();
      table.string('lifecycle', { length: 80 }).notNull();
      table.string('recordId', { length: 64 }).notNull();
      table.string('effect', { length: 128 }).notNull();
      table.boolean('stayBound').notNull();
      table.string('status', { length: 24 }).notNull();
      table.integer('attempts').notNull().defaultTo(0);
      table.integer('maxAttempts').notNull().defaultTo(1);
      table.json('result').nullable();
      table.text('error').nullable();
      table.datetimeTz('createdAt').notNull();
      table.datetimeTz('updatedAt').notNull();
      table.datetimeTz('claimedAt').nullable();
      table.datetimeTz('runAfter').nullable();
      table.json('continuation').nullable();
      table.datetimeTz('continuationDueAt').nullable().index();
      table.datetimeTz('continuationAbandonedAt').nullable().index();
      table.index(['status', 'id']);
      table.index(['lifecycle', 'recordId', 'id']);
    });
  },
  async down({ builder }) {
    await builder.dropCollection('lifecycleEffectRuns');
    await builder.dropCollection('lifecycleTransitions');
    await builder.dropCollection('infraHostAgentAudit');
    await builder.dropCollection('infraHostAgentUpdates');
    await builder.dropCollection('infraHostAgentWaves');
    await builder.dropCollection('infraHostAgentBindings');
    await builder.dropCollection('infraHostAgentTargets');
  },
});
