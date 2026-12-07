import { defineMigration } from '@nocobase/db';

export default defineMigration({
  name: '202612060013_create_agent_check_buckets',
  async up({ builder }) {
    await builder.createCollection('infraAgentCheckBuckets', (table) => {
      table.string('id', { length: 36 }).notNull().primary();
      table.string('assignmentId', { length: 36 }).notNull();
      table.string('bindingId', { length: 36 }).notNull();
      table.integer('revision').notNull();
      table.integer('bucketSeconds').notNull();
      table.bigInt('endsAt').notNull();
      table.bigInt('at').notNull();
      table.integer('success').notNull();
      table.integer('failure').notNull();
      table.integer('unknown').notNull();
      table.bigInt('durationSum').notNull();
      table.integer('durationMin').notNull();
      table.integer('durationMax').notNull();
      table.foreignKey('assignmentId', { references: { collection: 'infraAgentCheckAssignments', fields: ['id'] }, onDelete: 'cascade' });
      table.unique(['assignmentId', 'bindingId', 'revision', 'bucketSeconds', 'at']);
      table.index('endsAt');
      table.index(['bucketSeconds', 'at']);
      table.index(['assignmentId', 'at', 'id']);
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraAgentCheckBuckets');
  },
});
