import { defineMigration, type MigrationDefinition } from '@nocobase/db';

const migration: MigrationDefinition = defineMigration({
  name: '202611290004_extend_infra_service_providers',
  async up({ builder }) {
    await builder.alterCollection('infraServiceProviders', (collection) => {
      collection.string('consoleUrl', { length: 2048 }).nullable();
      collection.boolean('enabled').notNull().defaultTo(true);
    });
  },
  async down({ builder }) {
    await builder.alterCollection('infraServiceProviders', (collection) => {
      collection.dropFields('consoleUrl', 'enabled');
    });
  },
});

export default migration;
