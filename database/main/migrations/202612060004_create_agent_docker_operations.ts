import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612060004_create_agent_docker_operations',
  async up({ builder }) {
    await builder.createCollection('infraAgentDockerSnapshots', (table) => {
      table.string('serverId', { length: 36 }).notNull().primary();
      table.foreignKey('serverId', { references: { collection: 'infraServers', fields: ['id'] }, onDelete: 'cascade' });
      table.string('bindingId', { length: 36 }).notNull();
      table.string('availability', { length: 24 }).notNull();
      table.json('containers').notNull();
      table.boolean('truncated').notNull();
      table.datetimeTz('observedAt').notNull();
      table.integer('revision').notNull();
    });
    await builder.createCollection('infraAgentDockerPolicies', (table) => {
      table.string('serverId', { length: 36 }).notNull();
      table.foreignKey('serverId', { references: { collection: 'infraServers', fields: ['id'] }, onDelete: 'cascade' });
      table.string('bindingId', { length: 36 }).notNull();
      table.string('target', { length: 64 }).notNull();
      table.json('window').nullable();
      table.primary(['serverId', 'bindingId', 'target']);
    });
    await builder.createCollection('infraAgentDockerPolicyAudit', (table) => {
      table.bigInt('id').primary().autoIncrement();
      table.string('serverId', { length: 36 }).notNull();
      table.string('bindingId', { length: 36 }).notNull();
      table.string('target', { length: 64 }).notNull();
      table.json('window').nullable();
      table.string('actorId', { length: 100 }).notNull();
      table.datetimeTz('at').notNull();
      table.index(['serverId', 'id']);
    });
    await builder.createCollection('infraAgentDockerJobs', (table) => {
      table.string('id', { length: 36 }).notNull().primary();
      table.string('serverId', { length: 36 }).notNull();
      table.string('bindingId', { length: 36 }).notNull();
      table.string('target', { length: 64 }).notNull();
      table.string('name', { length: 96 }).notNull();
      table.string('containerId', { length: 64 }).notNull();
      table.string('sourceId', { length: 71 }).notNull();
      table.string('digest', { length: 71 }).notNull();
      table.string('mode', { length: 8 }).notNull();
      table.datetimeTz('requestedAt').notNull();
      table.datetimeTz('deadline').notNull();
      table.string('reason', { length: 32 }).nullable();
      table.string('status', { length: 32 }).notNull();
      table.datetimeTz('statusChangedAt').notNull();
      table.integer('lifecycleVersion').notNull().defaultTo(0);
      table.string('lifecycleDefinition', { length: 80 }).notNull();
      table.index(['serverId', 'bindingId', 'status', 'requestedAt']);
      table.index(['serverId', 'bindingId', 'target', 'sourceId', 'digest']);
      table.index(['serverId', 'requestedAt', 'id']);
      table.index(['requestedAt', 'id']);
    });
  },
  async down({ builder, query }) {
    // 生命周期共用表属于既有迁移，仅移除本功能的记录。
    await query.deleteFrom('lifecycleTransitions').where('lifecycle', '=', 'agentDockerUpdate').execute();
    await builder.dropCollection('infraAgentDockerJobs');
    await builder.dropCollection('infraAgentDockerPolicyAudit');
    await builder.dropCollection('infraAgentDockerPolicies');
    await builder.dropCollection('infraAgentDockerSnapshots');
  },
});
