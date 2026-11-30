import { defineMigration, type MigrationDefinition } from '@nocobase/db';

const migration: MigrationDefinition = defineMigration({
  name: '202611300002_widen_provider_logo_storage',
  // SQLite rebuilds this referenced table for ALTER COLUMN. Its driver manages
  // the rebuild transaction and foreign-key check; an outer transaction blocks that.
  transaction: false,
  async up({ builder }) {
    await builder.alterField('infraServiceProviders', 'logoUrl', { type: 'text', nullable: true });
  },
  async down({ builder, query }) {
    const uploaded = await query.selectFrom('infraServiceProviders').select('id')
      .where('logoUrl', 'like', 'data:image/jpeg;base64,%').limit(1).executeTakeFirst();
    if (uploaded) {
      throw new Error('Back up and remove or replace uploaded provider logos before rolling back logo storage.');
    }
    await builder.alterField('infraServiceProviders', 'logoUrl', { type: 'string', length: 2048, nullable: true });
  },
});

export default migration;
