import { defineMigration, type MigrationDefinition } from '@nocobase/db';

const migration: MigrationDefinition = defineMigration({
  name: '202612040004_index_reminder_history_resources',
  async up({ builder }) {
    await builder.alterCollection('infraReminderEvents', (table) => {
      table.index(['kind', 'resourceId', 'dispatchId'], { name: 'ix_infra_reminder_history_resource' });
    });
  },
  async down({ builder }) {
    await builder.dropIndex('infraReminderEvents', 'ix_infra_reminder_history_resource');
  },
});

export default migration;
