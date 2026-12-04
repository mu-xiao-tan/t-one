import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612040002_extend_server_maintenance_records',
  async up({ builder }) {
    await builder.alterCollection('infraServerMaintenance', (table) => {
      // 旧记录没有这些事实；不从维护日期、备注或当前账号推断。
      table.string('result', { length: 16 }).nullable();
      table.string('registrarId', { length: 64 }).nullable();
      table.string('registrarName', { length: 255 }).nullable();
      table.datetimeTz('registeredAt').nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('infraServerMaintenance', (table) => {
      table.dropFields('result', 'registrarId', 'registrarName', 'registeredAt');
    });
  },
});
