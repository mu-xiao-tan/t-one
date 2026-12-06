import type { PermissionWorkspaceSelection } from '@nocobase/app-plugin-authorization/client/settings';

import { inventory, inventoryKinds, supportsInventoryBatch, type InventoryKind } from '../../../shared/inventory.js';
import { inventoryActions, inventoryResource, inventoryRoutes } from '../inventory/catalog.js';
import { hostAgentResourceId } from '../host-agents/model.js';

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
    {
      type: 'composite',
      id: hostAgentResourceId,
      actions: ['bind', 'configure', 'update', 'history'],
      actionDescriptions: {
        bind: { key: 'hostAgents.actions.bind.description' },
        configure: { key: 'hostAgents.actions.configure.description' },
        update: { key: 'hostAgents.actions.update.description' },
        history: { key: 'hostAgents.actions.history.description' },
      },
      scopeTitles: { [inventory.servers.collection]: { key: 'inventory.servers.title' } },
    },
    {
      type: 'composite',
      id: 'infraBook.agentDocker',
      actions: ['update'],
      actionDescriptions: { update: { key: 'agentDocker.permission.description' } },
      scopeTitles: { [inventory.servers.collection]: { key: 'agentDocker.permission.scope' } },
    },
  ],
  pages: {
    ...Object.fromEntries(inventoryKinds.map((kind) => [inventoryRoutes[kind], {
      primary: [inventoryResource(kind)],
      related: [
        ...relatedKinds(kind).map(inventoryResource),
        ...(kind === 'servers' || kind === 'domains' ? ['infraBook.assignees'] : []),
        ...(kind === 'servers' ? [hostAgentResourceId, inventoryResource('deployments'), inventoryResource('dockers')] : []),
      ],
    }])),
    agentOverview: { primary: [inventoryResource('servers')] },
    agentHealth: { primary: [inventoryResource('servers')] },
    agentMonitoring: { primary: [inventoryResource('servers')] },
    agentChecks: { primary: [inventoryResource('servers')], related: [hostAgentResourceId] },
    agentDocker: { primary: [inventoryResource('servers')], related: ['infraBook.agentDocker'] },
    agentOperations: { primary: [inventoryResource('servers')], related: [hostAgentResourceId] },
    hostAgentSettings: { primary: [inventoryResource('servers')], related: [hostAgentResourceId] },
  },
};
