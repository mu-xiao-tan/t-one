import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612060005_add_host_agent_preview_updates',
  // SQLite rebuilds the referenced bindings table on rollback.
  transaction: false,
  async up({ builder }) {
    await builder.alterCollection('infraHostAgentBindings', (table) => {
      table.boolean('previewUpdates').notNull().defaultTo(false);
    });
  },
  async down({ builder }) {
    await builder.alterCollection('infraHostAgentBindings', (table) => {
      table.dropFields('previewUpdates');
    });
  },
});
