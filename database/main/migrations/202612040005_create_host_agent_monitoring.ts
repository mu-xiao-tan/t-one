import { defineMigration, type CollectionDefinitionBuilder } from '@nocobase/db';

function server(table: CollectionDefinitionBuilder) {
  table.string('serverId', { length: 36 }).notNull();
  table.foreignKey('serverId', { references: { collection: 'infraServers', fields: ['id'] }, onDelete: 'cascade' });
}

function binding(table: CollectionDefinitionBuilder) {
  table.string('bindingId', { length: 36 }).notNull();
  table.foreignKey('bindingId', { references: { collection: 'infraHostAgentBindings', fields: ['id'] } });
}

export default defineMigration({
  name: '202612040005_create_host_agent_monitoring',
  async up({ builder }) {
    await builder.createCollection('infraHostMonitorPolicies', (table) => {
      server(table);
      table.primary('serverId');
      table.integer('revision').notNull();
      table.json('processNames').notNull();
      table.json('probeUrls').notNull();
      table.json('thresholds').notNull();
      table.boolean('notify').notNull();
    });
    await builder.createCollection('infraHostMonitorLive', (table) => {
      server(table);
      binding(table);
      table.primary('bindingId');
      table.bigInt('at').notNull();
      table.bigInt('receivedAt').notNull();
      table.integer('revision').notNull();
      table.json('observation').notNull();
    });
    await builder.createCollection('infraHostMonitorSamples', (table) => {
      server(table);
      binding(table);
      table.bigInt('at').notNull();
      table.double('cpuPercent').nullable();
      table.double('memoryPercent').nullable();
      table.double('rootDiskPercent').nullable();
      table.primary(['bindingId', 'at']);
      table.index(['serverId', 'at']);
      table.index('at');
    });
    await builder.createCollection('infraHostMonitorRollups', (table) => {
      server(table);
      binding(table);
      table.bigInt('at').notNull();
      table.json('metrics').notNull();
      table.primary(['bindingId', 'at']);
      table.index(['serverId', 'at']);
      table.index('at');
    });
    await builder.createCollection('infraHostMonitorBatches', (table) => {
      server(table);
      binding(table);
      table.string('id', { length: 36 }).notNull();
      table.string('digest', { length: 64 }).notNull();
      table.bigInt('at').notNull().index();
      table.primary(['bindingId', 'id']);
    });
    await builder.createCollection('infraHostMonitorAlertStates', (table) => {
      server(table);
      binding(table);
      table.string('key', { length: 256 }).notNull();
      table.string('state', { length: 12 }).notNull();
      table.integer('streak').notNull();
      table.bigInt('observedAt').notNull();
      table.integer('revision').notNull();
      table.primary(['bindingId', 'key']);
    });
    await builder.createCollection('infraHostMonitorEvents', (table) => {
      server(table);
      binding(table);
      table.string('id', { length: 36 }).primary();
      table.string('key', { length: 256 }).notNull();
      table.string('state', { length: 12 }).notNull();
      table.bigInt('at').notNull().index();
      table.boolean('notify').notNull();
      table.boolean('delivered').notNull();
      table.index(['serverId', 'at']);
      table.index(['notify', 'delivered', 'at']);
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraHostMonitorEvents');
    await builder.dropCollection('infraHostMonitorAlertStates');
    await builder.dropCollection('infraHostMonitorBatches');
    await builder.dropCollection('infraHostMonitorRollups');
    await builder.dropCollection('infraHostMonitorSamples');
    await builder.dropCollection('infraHostMonitorLive');
    await builder.dropCollection('infraHostMonitorPolicies');
  },
});
