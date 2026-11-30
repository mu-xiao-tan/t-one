import {
  defineMigration,
  type CollectionDefinitionBuilder,
  type MigrationDefinition,
} from '@nocobase/db';

function inventoryIdentity(collection: CollectionDefinitionBuilder) {
  collection.string('id', { length: 36 }).notNull().primary();
  collection.datetimeTz('updatedAt').notNull();
}

function expiration(collection: CollectionDefinitionBuilder) {
  collection.date('expiresAt').nullable().index();
  collection.decimal('price', { precision: 15, scale: 2 }).nullable();
  collection.string('assigneeId', { length: 64 }).nullable().index();
  collection.foreignKey('assigneeId', {
    references: { collection: 'user', fields: ['id'] },
    onDelete: 'set null',
  });
  collection.belongsTo('assignee', 'user', { targetKey: 'id', foreignKey: 'assigneeId', constraints: false });
  collection.boolean('enabled').notNull().defaultTo(true);
  collection.boolean('remind').notNull().defaultTo(false);
  collection.text('notes').nullable();
}

const migration: MigrationDefinition = defineMigration({
  name: '202611290005_create_infra_inventory',
  async up({ builder }) {
    await builder.createCollection('infraServers', (collection) => {
      inventoryIdentity(collection);
      collection.string('name', { length: 255 }).notNull();
      collection.string('providerId', { length: 36 }).nullable().index();
      collection.foreignKey('providerId', {
        references: { collection: 'infraServiceProviders', fields: ['id'] },
        onDelete: 'restrict',
      });
      collection.belongsTo('provider', 'infraServiceProviders', { targetKey: 'id', foreignKey: 'providerId', constraints: false });
      collection.string('account', { length: 255 }).nullable();
      collection.string('instanceId', { length: 255 }).nullable();
      collection.string('region', { length: 255 }).nullable();
      collection.json('publicIps').nullable();
      collection.json('privateIps').nullable();
      collection.integer('cpu').nullable();
      collection.double('memory').nullable();
      collection.double('disk').nullable();
      collection.double('bandwidth').nullable();
      collection.string('os', { length: 255 }).nullable();
      collection.string('managementUrl', { length: 2048 }).nullable();
      collection.date('openedAt').nullable();
      expiration(collection);
    });
    await builder.createCollection('infraDomains', (collection) => {
      inventoryIdentity(collection);
      collection.string('domain', { length: 253 }).notNull().unique();
      collection.string('registrarId', { length: 36 }).nullable().index();
      collection.string('dnsProviderId', { length: 36 }).nullable().index();
      for (const [field, key] of [['registrar', 'registrarId'], ['dnsProvider', 'dnsProviderId']] as const) {
        collection.foreignKey(key, {
          references: { collection: 'infraServiceProviders', fields: ['id'] },
          onDelete: 'restrict',
        });
        collection.belongsTo(field, 'infraServiceProviders', { targetKey: 'id', foreignKey: key, constraints: false });
      }
      collection.date('registeredAt').nullable();
      collection.string('owner', { length: 255 }).nullable();
      expiration(collection);
    });
    await builder.createCollection('infraDomainServers', (collection) => {
      collection.string('domainId', { length: 36 }).notNull();
      collection.string('serverId', { length: 36 }).notNull().index();
      collection.primary(['domainId', 'serverId']);
      collection.foreignKey('domainId', {
        references: { collection: 'infraDomains', fields: ['id'] },
        onDelete: 'restrict',
      });
      collection.foreignKey('serverId', {
        references: { collection: 'infraServers', fields: ['id'] },
        onDelete: 'restrict',
      });
    });
    await builder.alterCollection('infraServers', (collection) => {
      collection.belongsToMany('domains', 'infraDomains', {
        sourceKey: 'id', targetKey: 'id',
        through: 'infraDomainServers', foreignKey: 'serverId', otherKey: 'domainId', constraints: false,
      });
    });
    await builder.alterCollection('infraDomains', (collection) => {
      collection.belongsToMany('servers', 'infraServers', {
        sourceKey: 'id', targetKey: 'id',
        through: 'infraDomainServers', foreignKey: 'domainId', otherKey: 'serverId', constraints: false,
      });
    });
    await builder.createCollection('infraDeployments', (collection) => {
      inventoryIdentity(collection);
      collection.string('subdomain', { length: 253 }).notNull();
      collection.string('domainId', { length: 36 }).notNull();
      collection.string('serverId', { length: 36 }).notNull().index();
      collection.text('description').nullable();
      collection.unique(['domainId', 'subdomain']);
      collection.foreignKey('domainId', {
        references: { collection: 'infraDomains', fields: ['id'] },
        onDelete: 'restrict',
      });
      collection.foreignKey('serverId', {
        references: { collection: 'infraServers', fields: ['id'] },
        onDelete: 'restrict',
      });
      collection.belongsTo('domain', 'infraDomains', { targetKey: 'id', foreignKey: 'domainId', nullable: false, constraints: false });
      collection.belongsTo('server', 'infraServers', { targetKey: 'id', foreignKey: 'serverId', nullable: false, constraints: false });
    });
    await builder.createCollection('infraDockers', (collection) => {
      inventoryIdentity(collection);
      collection.string('serverId', { length: 36 }).notNull();
      collection.string('name', { length: 255 }).notNull();
      collection.string('image', { length: 255 }).notNull();
      collection.text('ports').nullable();
      collection.text('compose').nullable();
      collection.text('command').nullable();
      collection.text('notes').nullable();
      collection.unique(['serverId', 'name']);
      collection.foreignKey('serverId', {
        references: { collection: 'infraServers', fields: ['id'] },
        onDelete: 'restrict',
      });
      collection.belongsTo('server', 'infraServers', { targetKey: 'id', foreignKey: 'serverId', nullable: false, constraints: false });
    });
    await builder.createCollection('infraDockerDeployments', (collection) => {
      collection.string('dockerId', { length: 36 }).notNull();
      collection.string('deploymentId', { length: 36 }).notNull().index();
      collection.primary(['dockerId', 'deploymentId']);
      collection.foreignKey('dockerId', {
        references: { collection: 'infraDockers', fields: ['id'] },
        onDelete: 'cascade',
      });
      collection.foreignKey('deploymentId', {
        references: { collection: 'infraDeployments', fields: ['id'] },
        onDelete: 'restrict',
      });
    });
    await builder.alterCollection('infraDockers', (collection) => {
      collection.belongsToMany('deployments', 'infraDeployments', {
        sourceKey: 'id', targetKey: 'id',
        through: 'infraDockerDeployments', foreignKey: 'dockerId', otherKey: 'deploymentId', constraints: false,
      });
    });
    await builder.createCollection('infraServerMaintenance', (collection) => {
      collection.string('id', { length: 36 }).notNull().primary();
      collection.string('serverId', { length: 36 }).notNull();
      collection.date('performedAt').notNull();
      collection.string('summary', { length: 1000 }).notNull();
      collection.text('notes').nullable();
      collection.foreignKey('serverId', {
        references: { collection: 'infraServers', fields: ['id'] },
        onDelete: 'restrict',
      });
      collection.index(['serverId', 'performedAt', 'id']);
    });
  },
  async down({ builder }) {
    await builder.dropCollection('infraServerMaintenance');
    await builder.alterCollection('infraDockers', (collection) => { collection.dropField('deployments'); });
    await builder.alterCollection('infraServers', (collection) => { collection.dropField('domains'); });
    await builder.alterCollection('infraDomains', (collection) => { collection.dropField('servers'); });
    await builder.dropCollection('infraDockerDeployments');
    await builder.dropCollection('infraDockers');
    await builder.dropCollection('infraDeployments');
    await builder.dropCollection('infraDomainServers');
    await builder.dropCollection('infraDomains');
    await builder.dropCollection('infraServers');
  },
});

export default migration;
