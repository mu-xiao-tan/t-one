import { defineMigration } from '@nocobase/db';

const collections = ['infraServiceProviders', 'infraServers', 'infraDomains', 'infraDeployments', 'infraDockers'] as const;

export default defineMigration({
  name: '202612040003_add_inventory_created_at',
  // SQLite 删列会重建被其他台账引用的表；由驱动在自己的事务中处理外键。
  transaction: false,
  async up({ builder }) {
    for (const collection of collections) {
      // 旧记录只有最后修改时间，不能将它当作创建时间回填。
      await builder.alterCollection(collection, (table) => { table.datetimeTz('createdAt').nullable(); });
    }
  },
  async down({ builder }) {
    for (const collection of collections) {
      await builder.alterCollection(collection, (table) => { table.dropFields('createdAt'); });
    }
  },
});
