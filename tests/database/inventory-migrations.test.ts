import { createRequire } from 'node:module';
import path from 'node:path';
import { createDatabaseTest, describeMigration } from '@nocobase/app-testing/server';
import {
  type DatabaseConnection,
  isUniqueConstraintViolation,
  type MigrationSource,
} from '@nocobase/db';
import { expect } from 'vitest';

const require = createRequire(import.meta.url);

const sources: readonly MigrationSource[] = [
  {
    packageName: '@nocobase/app-plugin-authentication',
    directory: path.join(path.dirname(require.resolve('@nocobase/app-plugin-authentication/package.json')), 'dist/database/migrations'),
  },
  {
    packageName: 't-one',
    directory: path.resolve(import.meta.dirname, '../../database/main/migrations'),
  },
];

describeMigration('202611290004_extend_infra_service_providers', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServiceProviders').values({
      id: 'ab8aacaa-4a5d-4893-8910-bbcae26c590b',
      name: 'Existing provider',
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    }).execute();
  },
  async up({ connection }) {
    expect(await connection.repository('infraServiceProviders').findOne({ filter: { name: 'Existing provider' } })).toMatchObject({
      enabled: true,
      consoleUrl: null,
    });
  },
  async down({ connection }) {
    expect(await connection.repository('infraServiceProviders').findOne({ filter: { name: 'Existing provider' } })).toMatchObject({
      id: 'ab8aacaa-4a5d-4893-8910-bbcae26c590b',
    });
  },
});

describeMigration('202611290005_create_infra_inventory', {
  sources,
  async up({ expectCollection }) {
    await expectCollection('infraDeployments').toHaveIndex(['domainId', 'subdomain'], { unique: true });
    await expectCollection('infraDeployments').toHaveForeignKey(['serverId'], 'infraServers');
    await expectCollection('infraServers').toHaveForeignKey(['assigneeId'], 'user');
    await expectCollection('infraDockerDeployments').toHaveForeignKey(['deploymentId'], 'infraDeployments');
  },
});

const inventoryCollections = ['infraServiceProviders', 'infraServers', 'infraDomains', 'infraDeployments', 'infraDockers'] as const;

describeMigration('202612040003_add_inventory_created_at', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraServiceProviders').values({
      id: 'ab8aacaa-4a5d-4893-8910-bbcae26c590b', name: 'Legacy provider', updatedAt: new Date('2026-01-01T00:00:00Z'),
    }).execute();
  },
  async up({ connection, expectCollection }) {
    for (const collection of inventoryCollections) await expectCollection(collection).toHaveField('createdAt', { type: 'datetimeTz', nullable: true });
    expect(await connection.repository('infraServiceProviders').findOne({ filter: { name: 'Legacy provider' } })).toMatchObject({ createdAt: null });
    await expectCollection('infraDeployments').toHaveForeignKey(['serverId'], 'infraServers');
  },
  async down({ connection, expectCollection }) {
    for (const collection of inventoryCollections) await expectCollection(collection).not.toHaveField('createdAt');
    expect(await connection.repository('infraServiceProviders').findOne({ filter: { name: 'Legacy provider' } })).toMatchObject({
      id: 'ab8aacaa-4a5d-4893-8910-bbcae26c590b',
    });
    await expectCollection('infraDeployments').toHaveForeignKey(['serverId'], 'infraServers');
  },
});

describeMigration('202611290006_create_inventory_reminders', {
  sources,
  async up({ expectCollection }) {
    await expectCollection('infraReminderDispatches').toHaveIndex(['localDate', 'recipientId'], { unique: true });
    await expectCollection('infraReminderEvents').toHaveForeignKey(['dispatchId'], 'infraReminderDispatches');
  },
});

const reminderRulesMigration = '202611290007_split_inventory_reminder_rules';
const legacyPolicy = {
  id: 'global',
  revision: 'ab8aacaa-4a5d-4893-8910-bbcae26c590b',
  settings: {
    enabled: true,
    offsets: [-14, 0, 3],
    time: '16:45',
    timezone: 'Asia/Shanghai',
    emailEnabled: true,
    receivers: ['reminder-recipient'],
  },
};
const upgradedRules = [
  { offsetDays: -14, time: '16:45', channels: ['inbox', 'email'] },
  { offsetDays: 0, time: '16:45', channels: ['inbox', 'email'] },
  { offsetDays: 3, time: '16:45', channels: ['inbox', 'email'] },
];
const upgradedPolicy = {
  id: legacyPolicy.id,
  revision: legacyPolicy.revision,
  settings: {
    enabled: true,
    timezone: 'Asia/Shanghai',
    rules: { servers: upgradedRules, domains: upgradedRules },
    receivers: ['reminder-recipient'],
  },
};
const legacyDispatch = {
  id: 'bfea18dd-a0bb-4865-ad51-fb8e17e98f70',
  localDate: '2026-11-30',
  recipientId: 'reminder-recipient',
  createdAt: '2026-11-30T08:45:00.000Z',
  inboxStatus: 'accepted',
  emailStatus: 'skipped',
  inboxClaimedAt: '2026-11-30T08:45:01.000Z',
  emailClaimedAt: null,
  inboxNotificationId: 'provider-history-id',
  emailNotificationId: null,
};
const legacyEvent = {
  id: 'f6d94d0666d670adcfe613860cfa19bf915a08644a3c18519dd05bd3f1e20677',
  kind: 'servers',
  resourceId: '58ca1415-b955-4b76-9855-6734f995a0af',
  expiresAt: '2026-11-30',
  offsetDays: 0,
  recipientId: 'reminder-recipient',
  dispatchId: legacyDispatch.id,
};
const legacyRun = { id: '2026-11-30' };

async function insertLegacyReminderFixture(connection: DatabaseConnection) {
  await connection.query.insertInto('infraReminderPolicy').values(legacyPolicy).execute();
  await connection.query.insertInto('infraReminderDispatches').values(legacyDispatch).execute();
  await connection.query.insertInto('infraReminderEvents').values(legacyEvent).execute();
  await connection.query.insertInto('infraReminderRuns').values(legacyRun).execute();
}

describeMigration(reminderRulesMigration, {
  sources,
  async before({ connection }) {
    await insertLegacyReminderFixture(connection);
  },
  async up({ connection, expectCollection }) {
    const dispatches = expectCollection('infraReminderDispatches');
    const events = expectCollection('infraReminderEvents');
    await dispatches.toHaveField('localTime', { type: 'string', nullable: false, length: 5 });
    await dispatches.toHaveIndex(['localDate', 'localTime', 'recipientId'], { unique: true });
    await dispatches.not.toHaveIndex(['localDate', 'recipientId']);
    await events.toHaveField('inbox', { type: 'boolean', nullable: false });
    await events.toHaveField('email', { type: 'boolean', nullable: false });
    await events.toHaveForeignKey(['dispatchId'], 'infraReminderDispatches', { referencedFields: ['id'] });
    expect(await connection.repository('infraReminderPolicy').findMany()).toEqual([upgradedPolicy]);
    expect(await connection.repository('infraReminderDispatches').findMany()).toEqual([
      { ...legacyDispatch, localTime: '' },
    ]);
    expect(await connection.repository('infraReminderEvents').findMany()).toEqual([
      { ...legacyEvent, inbox: true, email: true },
    ]);
    expect(await connection.repository('infraReminderRuns').findMany()).toEqual([legacyRun]);
  },
  async down({ connection }) {
    expect(await connection.repository('infraReminderPolicy').findMany()).toEqual([legacyPolicy]);
    expect(await connection.repository('infraReminderDispatches').findMany()).toEqual([legacyDispatch]);
    expect(await connection.repository('infraReminderEvents').findMany()).toEqual([legacyEvent]);
    expect(await connection.repository('infraReminderRuns').findMany()).toEqual([legacyRun]);
  },
});

const test = createDatabaseTest();

test('rejects rollback of independent reminder rules without changing the stored policy or schema', async ({ database, connection, expectCollection }) => {
  const migrator = database.createMigrator({ sources });
  await migrator.upTo('202611290006_create_inventory_reminders');
  await insertLegacyReminderFixture(connection);
  await migrator.upTo(reminderRulesMigration);
  const settings = {
    ...upgradedPolicy.settings,
    rules: {
      servers: upgradedRules,
      domains: [{ offsetDays: 0, time: '08:30', channels: ['email'] }],
    },
  };
  const policies = connection.repository('infraReminderPolicy');
  await policies.updateOne({ filter: { id: legacyPolicy.id }, values: { settings } });

  await expect(migrator.rollback()).rejects.toThrow(/both resource kinds must use the same/u);

  expect(await policies.findMany()).toEqual([{ ...upgradedPolicy, settings }]);
  await expectCollection('infraReminderDispatches').toHaveIndex(['localDate', 'localTime', 'recipientId'], { unique: true });
  expect(await connection.repository('infraReminderEvents').findMany()).toEqual([{ ...legacyEvent, inbox: true, email: true }]);
});

test('allows distinct same-day slots per recipient but refuses to collapse their dispatch history', async ({ database, connection, expectCollection }) => {
  const migrator = database.createMigrator({ sources });
  await migrator.upTo('202611290006_create_inventory_reminders');
  await insertLegacyReminderFixture(connection);
  await migrator.upTo(reminderRulesMigration);

  const morningDispatch = { ...legacyDispatch, id: 'fa2bb59a-19fd-4cb1-9d7b-7e1edf4e5d55', localTime: '08:30' };
  const afternoonDispatch = { ...legacyDispatch, id: '124c1ced-44d4-4450-867b-c82b0816a311', localTime: '16:45' };
  await connection.query.insertInto('infraReminderDispatches').values([morningDispatch, afternoonDispatch]).execute();
  await expect(connection.query.insertInto('infraReminderDispatches').values({
    ...morningDispatch,
    id: 'c2915d52-7386-4ea7-8e97-cb379ef9fed4',
  }).execute()).rejects.toSatisfy(isUniqueConstraintViolation);

  await expect(migrator.rollback()).rejects.toThrow(/dispatch history contains time slots/u);

  expect(await connection.query.selectFrom('infraReminderDispatches').select(['id', 'localTime']).orderBy('localTime').execute()).toEqual([
    { id: legacyDispatch.id, localTime: '' },
    { id: morningDispatch.id, localTime: '08:30' },
    { id: afternoonDispatch.id, localTime: '16:45' },
  ]);
  expect(await connection.repository('infraReminderPolicy').findMany()).toEqual([upgradedPolicy]);
  await expectCollection('infraReminderEvents').toHaveForeignKey(['dispatchId'], 'infraReminderDispatches');
});

describeMigration('202612040004_index_reminder_history_resources', {
  sources,
  async before({ connection }) {
    await connection.query.insertInto('infraReminderDispatches').values({ ...legacyDispatch, localTime: '08:30' }).execute();
    await connection.query.insertInto('infraReminderEvents').values({ ...legacyEvent, inbox: true, email: false }).execute();
  },
  async up({ connection, expectCollection }) {
    await expectCollection('infraReminderEvents').toHaveIndex(['kind', 'resourceId', 'dispatchId']);
    expect(await connection.repository('infraReminderEvents').findMany()).toEqual([{ ...legacyEvent, inbox: true, email: false }]);
  },
  async down({ connection, expectCollection }) {
    await expectCollection('infraReminderEvents').not.toHaveIndex(['kind', 'resourceId', 'dispatchId']);
    await expectCollection('infraReminderEvents').toHaveForeignKey(['dispatchId'], 'infraReminderDispatches');
    expect(await connection.repository('infraReminderEvents').findMany()).toEqual([{ ...legacyEvent, inbox: true, email: false }]);
  },
});
