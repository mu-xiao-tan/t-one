import { encodeAuthorizationTitle, type PermissionGrant } from '@nocobase/authorization/core';
import { definePermissionSet } from '@nocobase/authorization/permission-sets';
import { defineSeed } from '@nocobase/db';

const inventorySlots = {
  'infraBook.serviceProviders': 'providers',
  'infraBook.servers': 'servers',
  'infraBook.domains': 'domains',
  'infraBook.deployments': 'deployments',
  'infraBook.dockers': 'dockers',
} as const;

function businessGrant(id: string, scopeKey: string, actions: readonly string[]): PermissionGrant {
  return {
    resource: { type: 'composite', id },
    actions: actions.map((action) => ({ action, policy: { type: 'composite', scopes: { [scopeKey]: 'allRecords' } } })),
  };
}

const roles = [
  { key: 'reader', actions: ['view'] },
  { key: 'maintainer', actions: ['view', 'create', 'edit', 'batchEdit', 'import', 'export', 'delete'] },
].map(({ key, actions }) => {
  const grants: PermissionGrant[] = [businessGrant('infraBook.assignees', 'assignees', ['view'])];
  for (const [id, scopeKey] of Object.entries(inventorySlots)) {
    grants.push({ resource: { type: 'page', id }, actions: [{ action: 'access' }] });
    grants.push(businessGrant(id, scopeKey, actions));
  }
  return definePermissionSet(`inventory-${key}`)
    .title({ key: `inventory.roles.${key}`, ns: 't-one' })
    .grant(...grants)
    .build();
});

export default defineSeed({
  name: '202611290006_seed_inventory_roles',
  async run({ query }) {
    const now = new Date();
    for (const role of roles) {
      const existing = await query.selectFrom('authorizationPermissionSets').select('id').where('key', '=', role.key).executeTakeFirst();
      if (existing) continue;
      await query.insertInto('authorizationPermissionSets').values({
        id: role.key,
        key: role.key,
        title: encodeAuthorizationTitle(role.title),
        grants: JSON.stringify(role.grants),
        createdAt: now,
        updatedAt: now,
      }).execute();
    }
  },
});
