import { defineMigration, type MigrationDefinition } from '@nocobase/db';

const migration: MigrationDefinition = defineMigration({
  name: '202611290001_create_infra_service_providers',
  async up({ builder }) {
    await builder.createCollection('infraServiceProviders', (collection) => {
      collection.string('id', { length: 36 }).notNull();
      collection.string('name', { length: 120 }).notNull();
      collection.string('website', { length: 500 }).nullable();
      collection.text('notes').nullable();
      collection.datetimeTz('updatedAt').notNull();
      collection.primary('id', { name: 'pk_infra_service_providers' });
      collection.unique('name', { name: 'uq_infra_service_providers_name' });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraServiceProviders');
  },
});

export default migration;
