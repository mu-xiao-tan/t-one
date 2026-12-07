import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612060014_agent_check_retirement',
  async up({ builder }) {
    await builder.alterCollection('infraAgentCheckAssignments', (table) => {
      table.boolean('notify', { defaultValue: false }).notNull();
      table.string('retiredLegacyKey', { length: 246 }).nullable();
      table.bigInt('retiredLegacyAt').nullable();
      table.string('retiredLegacyBy', { length: 128 }).nullable();
      table.index('latestId', { name: 'ix_infra_agent_check_latest' });
    });
    await builder.alterCollection('infraAgentCheckResults', (table) => {
      table.boolean('fastChecks', { defaultValue: false }).notNull();
      table.index('receivedAt', { name: 'ix_infra_agent_check_recent' });
    });
  },
  async down({ builder }) {
    await builder.dropIndex('infraAgentCheckResults', 'ix_infra_agent_check_recent');
    await builder.alterCollection('infraAgentCheckResults', (table) => { table.dropField('fastChecks'); });
    await builder.dropIndex('infraAgentCheckAssignments', 'ix_infra_agent_check_latest');
    await builder.alterCollection('infraAgentCheckAssignments', (table) => {
      table.dropFields('notify', 'retiredLegacyKey', 'retiredLegacyAt', 'retiredLegacyBy');
    });
  },
});
