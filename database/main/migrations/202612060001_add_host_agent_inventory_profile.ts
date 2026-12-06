import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612060001_add_host_agent_inventory_profile',
  // SQLite 删列会重建被其他表引用的台账和绑定表，由驱动处理外键事务。
  transaction: false,
  async up({ builder }) {
    await builder.alterCollection('infraServers', (table) => {
      table.boolean('agentInventorySync').notNull().defaultTo(false);
      table.text('agentNotes').nullable();
    });
    await builder.alterCollection('infraHostAgentBindings', (table) => {
      table.datetimeTz('inventoryProfileReportedAt').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('infraHostAgentBindings', (table) => {
      table.dropFields('inventoryProfileReportedAt');
    });
    await builder.alterCollection('infraServers', (table) => {
      table.dropFields('agentInventorySync', 'agentNotes');
    });
  },
});
