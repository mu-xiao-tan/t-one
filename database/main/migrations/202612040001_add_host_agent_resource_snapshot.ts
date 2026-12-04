import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612040001_add_host_agent_resource_snapshot',
  // SQLite 回滚删列时会重建被更新记录引用的绑定表；由驱动在其自己的事务中处理外键。
  transaction: false,
  async up({ builder }) {
    await builder.alterCollection('infraHostAgentBindings', (table) => {
      table.float('resourceCpuPercent').nullable();
      table.float('resourceMemoryPercent').nullable();
      table.float('resourceRootDiskPercent').nullable();
      table.datetimeTz('resourceReportedAt').nullable();
      table.datetimeTz('resourceExpiresAt').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('infraHostAgentBindings', (table) => {
      table.dropFields('resourceCpuPercent', 'resourceMemoryPercent', 'resourceRootDiskPercent', 'resourceReportedAt', 'resourceExpiresAt');
    });
  },
});
