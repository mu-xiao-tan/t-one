import type { PermissionWorkspaceSelection } from '@nocobase/app-plugin-authorization/client/settings';

import { inventory, inventoryKinds, supportsInventoryBatch, type InventoryKind } from '../../../shared/inventory.js';
import { inventoryActions, inventoryResource, inventoryRoutes } from '../inventory/catalog.js';

function title(kind: InventoryKind): string {
  return kind === 'providers' ? 'serviceProviders.title' : `inventory.${kind}.title`;
}

function relatedKinds(kind: InventoryKind): InventoryKind[] {
  return [...new Set(inventory[kind].fields.flatMap(({ target }) =>
    target && target !== 'users' ? [target] : [],
  ))];
}

/**
 * Configure this selection whenever the app adds a business feature. Give each action a localized description,
 * map each page's primary and related objects, and name additional scope slots with registered collection titles.
 * The authorization plugin reads it through its `workspace` option in `client/plugins.ts`; see
 * .agents/skills/nocobase-app-development/references/authorization.md for the role editor example.
 */
export const permissionWorkspaceSelection: PermissionWorkspaceSelection = {
  business: [
    ...inventoryKinds.map((kind) => {
      const actions = inventoryActions.filter((action) => action !== 'batchEdit' || supportsInventoryBatch(kind));
      return {
        type: 'composite' as const,
        id: inventoryResource(kind),
        actions,
        actionDescriptions: Object.fromEntries(actions.map((action) => [
          action,
          { key: `inventory.actions.${action}.description` },
        ])),
        scopeTitles: Object.fromEntries<{ key: string }>([
          ...[kind, ...relatedKinds(kind)].map((target) => [inventory[target].collection, { key: title(target) }] as const),
          ['user', { key: 'inventory.assignees.title' }],
          ...(kind === 'servers' ? ([['infraServerMaintenance', { key: 'inventory.maintenance.title' }]] as const) : []),
        ]),
        hiddenActionScopes: { create: [kind], import: [kind] },
      };
    }),
    {
      type: 'composite',
      id: 'infraBook.assignees',
      actions: ['view'],
      actionDescriptions: { view: { key: 'inventory.assignees.description' } },
      scopeTitles: { user: { key: 'inventory.assignees.title' } },
    },
  ],
  pages: Object.fromEntries(inventoryKinds.map((kind) => [inventoryRoutes[kind], {
    primary: [inventoryResource(kind)],
    related: [...relatedKinds(kind).map(inventoryResource), ...(kind === 'servers' || kind === 'domains' ? ['infraBook.assignees'] : [])],
  }])),
};
