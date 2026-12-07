import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612070001_create_agent_docker_history',
  async up({ builder }) {
    await builder.createCollection('infraAgentDockerHistory', (table) => {
      table.bigInt('id').primary().autoIncrement();
      table.string('bindingId', { length: 36 }).notNull();
      table.foreignKey('bindingId', { references: { collection: 'infraHostAgentBindings', fields: ['id'] }, onDelete: 'cascade' });
      table.string('projectKey', { length: 212 }).notNull();
      table.bigInt('at').notNull();
      table.bigInt('endsAt').notNull();
      table.integer('spanSeconds').notNull();
      table.bigInt('rollupAt').nullable();
      for (const metric of ['running', 'stopped', 'unhealthy']) {
        table.bigInt(`${metric}Sum`).notNull();
        table.bigInt(`${metric}Count`).notNull();
        table.integer(`${metric}Min`).nullable();
        table.integer(`${metric}Max`).nullable();
      }
      table.index(['bindingId', 'projectKey', 'at']);
      table.index(['spanSeconds', 'rollupAt', 'id']);
      table.index('endsAt');
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraAgentDockerHistory');
  },
});
