import { defineMigration, type CollectionDefinitionBuilder } from '@nocobase/db';

function dimension(table: CollectionDefinitionBuilder) {
  table.string('bindingId', { length: 36 }).notNull();
  table.foreignKey('bindingId', { references: { collection: 'infraHostAgentBindings', fields: ['id'] }, onDelete: 'cascade' });
  table.string('key', { length: 32 }).notNull();
  table.string('label', { length: 96 }).notNull();
  table.bigInt('at').notNull();
  table.integer('spanSeconds').notNull();
  table.boolean('raw').notNull();
  table.boolean('archived').notNull().defaultTo(false);
  table.index(['archived', 'at']);
  table.index(['archived', 'raw', 'at']);
  table.index(['archived', 'raw', 'spanSeconds', 'at']);
  table.index(['bindingId', 'archived', 'key', 'at']);
  table.index(['bindingId', 'archived', 'raw', 'at']);
}

export default defineMigration({
  name: '202612060011_create_host_monitoring_tiers',
  async up({ builder }) {
    // A single table makes reads atomic with respect to a concurrent rollup commit.
    await builder.createCollection('infraHostMonitorTiers', (table) => {
      dimension(table);
      table.primary(['bindingId', 'at', 'key', 'raw', 'spanSeconds']);
      table.bigInt('labelAt').notNull();
      table.json('metrics').notNull();
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraHostMonitorTiers');
  },
});
