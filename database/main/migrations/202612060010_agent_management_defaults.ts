import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612060010_agent_management_defaults',
  async up({ builder }) {
    await builder.createCollection('infraAgentDefaults', (table) => {
      table.string('id', { length: 20 }).notNull().primary();
      table.integer('revision').notNull();
      table.integer('heartbeatSeconds').nullable();
      table.json('hostRetention').notNull();
      table.json('checkRetention').notNull();
    });
    await builder.alterCollection('infraHostAgentTargets', (table) => {
      table.boolean('manualUpdate').nullable();
    });
    await builder.alterCollection('infraHostMonitorAlertStates', (table) => {
      table.bigInt('checkStartedAt').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('infraHostMonitorAlertStates', (table) => { table.dropFields('checkStartedAt'); });
    await builder.alterCollection('infraHostAgentTargets', (table) => { table.dropFields('manualUpdate'); });
    await builder.dropCollection('infraAgentDefaults');
  },
});
