import {
  authorizationToken,
  defineDatabasePermission,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { defineCompositeResource } from '@nocobase/authorization/core';
import { ServiceProvider } from '@nocobase/service-provider';
import { inventory, inventoryKinds, supportsInventoryBatch, type InventoryKind } from '../../shared/inventory.js';
import { serviceProviderResource } from './service-provider-permissions.js';

export const inventoryOperations = {
  view: 'read',
  create: 'create',
  edit: 'update',
  batchEdit: 'update',
  import: 'create',
  export: 'read',
  delete: 'delete',
} as const;
export type InventoryAction = keyof typeof inventoryOperations;

export const assigneeResource = 'infraBook.assignees';
export const assigneeCollection = 'user';

const localized = (key: string) => ({ key, ns: 't-one' });

export function inventoryResourceId(kind: InventoryKind): string {
  return kind === 'providers' ? serviceProviderResource : `infraBook.${kind}`;
}

export default class InventoryPermissions extends ServiceProvider<Application> {
  readonly name = 'app/inventory-permissions';

  override boot(): Promise<void> {
    const authz = this.app.container.resolve(authorizationToken);
    authz.ui.sections.add({ name: 'infraBook.inventory', title: localized('inventory.title'), parent: 'business' });
    for (const kind of inventoryKinds) {
      const { collection, fields } = inventory[kind];
      const title = localized(kind === 'providers' ? 'serviceProviders.title' : `inventory.${kind}.title`);
      const scalars = fields.filter((field) => !field.target).map(({ key }) => key);
      const writableScalars = fields.filter((field) => !field.target && !field.agentManaged).map(({ key }) => key);
      const relations = fields.filter((field) => field.target);
      const read = defineDatabasePermission((permission) => permission.collection(collection).title(title).read((fields) => {
        let node = fields.fields('id', 'createdAt', 'updatedAt', ...scalars);
        for (const { key, target, multiple } of relations) {
          if (!target) continue;
          const label = target === 'users' ? 'name' : inventory[target].titleField;
          node = node.relation(key, (edge) => multiple ? edge.fields('id') : edge.fields('id', label));
        }
        return node;
      }));
      const create = read.create((fields) => {
        let node = fields.fields('id', 'createdAt', 'updatedAt', ...writableScalars);
        for (const { key } of relations) node = node.relation(key, (edge) => edge.connect());
        return node;
      });
      const update = read.update((fields) => {
        let node = fields.fields('updatedAt', ...writableScalars);
        for (const { key, multiple, required } of relations) {
          node = node.relation(key, (edge) => multiple ? edge.set() : required ? edge.connect() : edge.connect().disconnect());
        }
        return node;
      });
      const actionTitle = (action: InventoryAction) => localized(
        kind === 'providers' && (action === 'view' || action === 'create' || action === 'edit')
          ? `serviceProviders.actions.${action}.title`
          : `inventory.actions.${action}.title`,
      );
      const resource = defineCompositeResource(inventoryResourceId(kind), (definition) => {
        const single = definition.title(title)
          .action('view', (action) => action.title(actionTitle('view')).grant(kind, read))
          .action('create', (action) => action.title(actionTitle('create')).grant(kind, create))
          .action('edit', (action) => action.title(actionTitle('edit')).grant(kind, update))
          .action('import', (action) => action.title(actionTitle('import')).grant(kind, create))
          .action('export', (action) => action.title(actionTitle('export')).grant(kind, read))
          .action('delete', (action) => action.title(actionTitle('delete')).grant(kind, read.delete()));
        return supportsInventoryBatch(kind)
          ? single.action('batchEdit', (action) => action.title(actionTitle('batchEdit')).grant(kind, update))
          : single;
      });
      authz.database.collections.add({ name: collection, title, actions: ['read', 'create', 'update', 'delete'] });
      authz.ui.place(authz.compositeResources.define(resource), { section: 'infraBook.inventory' });
    }
    const title = localized('inventory.assignees.title');
    const assignees = defineDatabasePermission((permission) => permission.collection(assigneeCollection).title(title).read(['id', 'name']));
    authz.database.collections.add({ name: assigneeCollection, title, actions: ['read'] });
    const assignee = defineCompositeResource(assigneeResource, (definition) => definition
      .title(title)
      .action('view', (action) => action.title(localized('inventory.actions.view.title')).grant('assignees', assignees)));
    authz.ui.place(authz.compositeResources.define(assignee), { section: 'infraBook.inventory' });
    return Promise.resolve();
  }
}
