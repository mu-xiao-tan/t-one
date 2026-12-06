import { defineMigration, type CollectionDefinitionBuilder } from '@nocobase/db';

function telemetryFields(table: CollectionDefinitionBuilder) {
  table.string('serverId', { length: 36 }).notNull();
  table.foreignKey('serverId', { references: { collection: 'infraServers', fields: ['id'] }, onDelete: 'cascade' });
  table.string('bindingId', { length: 36 }).notNull();
  table.foreignKey('bindingId', { references: { collection: 'infraHostAgentBindings', fields: ['id'] } });
  table.string('key', { length: 32 }).notNull();
  table.string('label', { length: 96 }).notNull();
  table.bigInt('at').notNull();
  table.primary(['bindingId', 'at', 'key']);
  table.index(['bindingId', 'key', 'at']);
  table.index('at');
}

export default defineMigration({
  name: '202612060003_extend_host_monitoring',
  async up({ builder }) {
    await builder.createCollection('infraHostTelemetrySamples', (table) => {
      telemetryFields(table);
      table.json('values').notNull();
    });
    await builder.createCollection('infraHostTelemetryRollups', (table) => {
      telemetryFields(table);
      table.bigInt('labelAt').notNull();
      table.json('metrics').notNull();
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraHostTelemetryRollups');
    await builder.dropCollection('infraHostTelemetrySamples');
  },
});
