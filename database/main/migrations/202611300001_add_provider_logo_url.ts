import { defineMigration, type MigrationDefinition } from '@nocobase/db';

const migration: MigrationDefinition = defineMigration({
  name: '202611300001_add_provider_logo_url',
  async up({ builder }) {
    await builder.alterCollection('infraServiceProviders', (collection) => {
      collection.string('logoUrl', { length: 2048 }).nullable();
    });
  },
  async down({ builder }) {
    await builder.alterCollection('infraServiceProviders', (collection) => {
      collection.dropFields('logoUrl');
    });
  },
});

export default migration;
