import { defineMigration, type MigrationDefinition } from '@nocobase/db';

const migration: MigrationDefinition = defineMigration({
  name: '202611290006_create_inventory_reminders',
  async up({ builder }) {
    await builder.createCollection('infraReminderPolicy', (table) => {
      table.string('id', { length: 16 }).notNull().primary();
      table.string('revision', { length: 36 }).notNull();
      table.json('settings').notNull();
    });
    await builder.createCollection('infraReminderRuns', (table) => {
      table.string('id', { length: 64 }).notNull().primary();
    });
    await builder.createCollection('infraReminderDispatches', (table) => {
      table.string('id', { length: 36 }).notNull().primary();
      table.string('localDate', { length: 10 }).notNull();
      table.string('recipientId', { length: 191 }).notNull();
      table.datetimeTz('createdAt').notNull();
      table.string('inboxStatus', { length: 16 }).notNull();
      table.string('emailStatus', { length: 16 }).notNull();
      table.datetimeTz('inboxClaimedAt').nullable();
      table.datetimeTz('emailClaimedAt').nullable();
      table.string('inboxNotificationId', { length: 191 }).nullable();
      table.string('emailNotificationId', { length: 191 }).nullable();
      table.unique(['localDate', 'recipientId'], { name: 'uq_infra_reminder_day_user' });
      table.index('createdAt', { name: 'ix_infra_reminder_history' });
      table.index('inboxStatus', { name: 'ix_infra_reminder_inbox' });
      table.index('emailStatus', { name: 'ix_infra_reminder_email' });
    });
    await builder.createCollection('infraReminderEvents', (table) => {
      table.string('id', { length: 64 }).notNull().primary();
      table.string('kind', { length: 12 }).notNull();
      table.string('resourceId', { length: 36 }).notNull();
      table.string('expiresAt', { length: 10 }).notNull();
      table.integer('offsetDays').notNull();
      table.string('recipientId', { length: 191 }).notNull();
      table.string('dispatchId', { length: 36 }).nullable();
      table.index(['dispatchId', 'recipientId'], { name: 'ix_infra_reminder_event_dispatch' });
      table.foreignKey('dispatchId', {
        name: 'fk_infra_reminder_event_dispatch',
        references: { collection: 'infraReminderDispatches', fields: ['id'] },
      });
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraReminderEvents');
    await builder.dropCollection('infraReminderDispatches');
    await builder.dropCollection('infraReminderRuns');
    await builder.dropCollection('infraReminderPolicy');
  },
});

export default migration;
