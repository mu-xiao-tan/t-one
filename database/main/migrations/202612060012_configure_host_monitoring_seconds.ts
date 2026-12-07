import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612060012_configure_host_monitoring_seconds',
  async up({ builder }) {
    await builder.alterCollection('infraHostMonitorPolicies', (table) => {
      table.json('trackedResources').nullable();
    });
    await builder.createCollection('infraHostMonitorSecondsState', (table) => {
      table.string('bindingId', { length: 36 }).primary();
      table.foreignKey('bindingId', { references: { collection: 'infraHostAgentBindings', fields: ['id'] }, onDelete: 'cascade' });
      table.bigInt('sealedBefore').notNull();
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraHostMonitorSecondsState');
    await builder.alterCollection('infraHostMonitorPolicies', (table) => {
      table.dropFields('trackedResources');
    });
  },
});
