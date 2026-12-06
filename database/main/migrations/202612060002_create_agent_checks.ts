import { defineMigration, type CollectionDefinitionBuilder } from '@nocobase/db';

function id(table: CollectionDefinitionBuilder, name: string) {
  return table.string(name, { length: 36 }).notNull();
}

export default defineMigration({
  name: '202612060002_create_agent_checks',
  async up({ builder }) {
    await builder.createCollection('infraAgentChecks', (table) => {
      id(table, 'id').primary();
      table.string('label', { length: 100 }).notNull();
      table.json('target').notNull();
      table.integer('intervalSeconds').notNull();
      table.integer('timeoutSeconds').notNull();
      table.boolean('enabled').notNull();
      table.integer('revision').notNull();
    });
    await builder.createCollection('infraAgentCheckAssignments', (table) => {
      id(table, 'id').primary();
      id(table, 'checkId');
      id(table, 'serverId');
      table.integer('revision').notNull();
      table.integer('slot').notNull();
      table.string('latestId', { length: 36 }).nullable();
      table.foreignKey('checkId', { references: { collection: 'infraAgentChecks', fields: ['id'] }, onDelete: 'cascade' });
      table.foreignKey('serverId', { references: { collection: 'infraServers', fields: ['id'] }, onDelete: 'cascade' });
      table.unique(['checkId', 'serverId']);
      table.unique(['serverId', 'slot']);
    });
    await builder.createCollection('infraAgentCheckResults', (table) => {
      id(table, 'id').primary();
      id(table, 'assignmentId');
      id(table, 'bindingId');
      id(table, 'observationId');
      table.foreignKey('assignmentId', { references: { collection: 'infraAgentCheckAssignments', fields: ['id'] }, onDelete: 'cascade' });
      table.foreignKey('bindingId', { references: { collection: 'infraHostAgentBindings', fields: ['id'] } });
      table.string('digest', { length: 64 }).notNull();
      table.integer('revision').notNull();
      table.bigInt('receivedAt').notNull();
      table.string('status', { length: 12 }).notNull();
      table.string('outcome', { length: 12 }).notNull();
      table.integer('durationMs').notNull();
      table.integer('httpStatus').nullable();
      table.unique(['assignmentId', 'bindingId', 'observationId']);
      table.index(['assignmentId', 'receivedAt', 'id']);
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraAgentCheckResults');
    await builder.dropCollection('infraAgentCheckAssignments');
    await builder.dropCollection('infraAgentChecks');
  },
});
