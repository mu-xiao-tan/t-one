import { authorizationToken, defineDatabasePermission } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import { defineCompositeResource } from '@nocobase/authorization/core';
import { databaseManagerToken, type DatabaseConnection, type RepositoryPolicy } from '@nocobase/db';
import { createServiceToken, ServiceProvider, type ServiceToken } from '@nocobase/service-provider';
import { inventory } from '../../shared/inventory.js';
import InventoryService, { type InventoryAccess } from './inventory.js';
import { denied, missing } from './inventory-validation.js';
import HostAgents from './host-agents.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import { targetCollection } from './host-agent-state.js';

export const hostAgentsResource = 'infraBook.hostAgents';
export const hostAgentActions = ['bind', 'configure', 'update', 'history'] as const;
export type HostAgentAction = (typeof hostAgentActions)[number];
export const hostAgentsToken: ServiceToken<HostAgents> = createServiceToken('app/host-agents');
const serverCollection = inventory.servers.collection;
const noWrites = { create: false, update: false, delete: false } as const;

const localized = (key: string, defaultValue: string) => ({ key: `hostAgents.${key}`, ns: 't-one', defaultValue });
const title = localized('title', 'Host Agent');

export default class HostAgentProvider extends ServiceProvider<Application> {
  readonly name = 'app/host-agents';

  override register(): void {
    this.app.container.singleton(hostAgentsToken, () => new HostAgents(this.app.container.resolve(databaseManagerToken)));
  }

  override boot(): Promise<void> {
    const authz = this.app.container.resolve(authorizationToken);
    const servers = defineDatabasePermission((p) => p.collection(serverCollection).read(['id']));
    const resource = defineCompositeResource(hostAgentsResource, (definition) => definition.title(title)
      .action('bind', (action) => action.title(localized('actions.bind.title', 'Bind')).grant('servers', servers))
      .action('configure', (action) => action.title(localized('actions.configure.title', 'Configure')).grant('servers', servers))
      .action('update', (action) => action.title(localized('actions.update.title', 'Update')).grant('servers', servers))
      .action('history', (action) => action.title(localized('actions.history.title', 'View history')).grant('servers', servers)));
    authz.ui.place(authz.compositeResources.define(resource), { section: 'infraBook.inventory' });
    authz.settings.add({ id: hostAgentsResource, title, actions: [{ name: 'read', title: localized('actions.view.title', 'View') }] });
    authz.ui.place({ type: 'settings', id: hostAgentsResource }, { section: 'automation' });
    return Promise.resolve();
  }
}

const hasId = (read: RepositoryPolicy['read'] | undefined) => read === true || Boolean(read && read.fields && read.fields.includes('id'));

export class HostAgentAccess {
  constructor(private readonly inventoryService: InventoryService) {}

  async view(access: InventoryAccess): Promise<RepositoryPolicy> {
    const policy = await this.inventoryService.requireAction(access, 'servers', 'view');
    if (!hasId(policy.read)) throw denied();
    return policy;
  }

  private async action(access: InventoryAccess, action: HostAgentAction) {
    const decision = await access.authorize({ resource: { type: 'composite', id: hostAgentsResource }, action });
    if (decision.effect === 'deny') return undefined;
    const policy = decision.conditions?.database?.[serverCollection];
    return hasId(policy?.read) ? policy : undefined;
  }

  async requireAction(access: InventoryAccess, action: HostAgentAction): Promise<RepositoryPolicy> {
    const policy = await this.action(access, action);
    if (!policy) throw denied();
    return policy;
  }

  async visibleIds(tx: DatabaseConnection, view: RepositoryPolicy, serverIds: readonly string[]) {
    const rows = await tx.repository(serverCollection).withPolicy(view).narrow({ ...noWrites, read: { scope: true, fields: ['id'] } })
      .findMany({ filter: (filter) => filter.or(serverIds.map((id) => filter.string('id').eq(id))), select: (select) => select.fields('id') });
    return rows.flatMap(({ id }) => typeof id === 'string' ? [id] : []);
  }

  async boundServers(tx: DatabaseConnection, view: RepositoryPolicy) {
    const bindings = await tx.query.selectFrom(`${targetCollection} as target`)
      .innerJoin(`${bindingCollection} as binding`, 'target.bindingId', 'binding.id')
      .where('binding.status', '=', 'active')
      .select(['target.serverId', 'binding.os']).execute<{ serverId: string; os: string | null }>();
    const platforms = new Map(bindings.map(({ serverId, os }) => [serverId, os]));
    // 先取有效绑定，再通过台账策略投影；字段不可读时绝不泄漏服务器名称。
    const read = view.read;
    const named = read === true || Boolean(read && read.fields && read.fields.includes('name'));
    const fields = named ? ['id', 'name'] : ['id'];
    const visible = [];
    for (let offset = 0; offset < bindings.length; offset += 100) {
      const batch = bindings.slice(offset, offset + 100);
      const rows = await tx.repository(serverCollection).withPolicy(view).narrow({ ...noWrites, read: { scope: true, fields } })
        .findMany({ filter: (f) => f.or(batch.map(({ serverId }) => f.string('id').eq(serverId))), select: (s) => s.fields(...fields) });
      for (const row of rows) {
        if (typeof row.id === 'string') visible.push({ id: row.id, name: typeof row.name === 'string' ? row.name : null, os: platforms.get(row.id) ?? null });
      }
    }
    return visible;
  }

  async updateIds(tx: DatabaseConnection, access: InventoryAccess, serverIds: readonly string[]) {
    const policy = await this.action(access, 'update');
    const keys = access.identity.keyScope?.objects(hostAgentsResource);
    const ids = keys === undefined || keys === 'all' ? serverIds : serverIds.filter((id) => keys.includes(id));
    return new Set(policy && ids.length ? await this.visibleIds(tx, policy, ids) : []);
  }

  private async inAction(tx: DatabaseConnection, access: InventoryAccess, policy: RepositoryPolicy, serverId: string) {
    const keys = access.identity.keyScope?.objects(hostAgentsResource);
    if (keys !== undefined && keys !== 'all' && !keys.includes(serverId)) return false;
    return tx.repository(serverCollection).withPolicy(policy).exists({ filter: { id: serverId } });
  }

  async requireRow(tx: DatabaseConnection, access: InventoryAccess, view: RepositoryPolicy, serverId: string, action?: RepositoryPolicy) {
    if (!(await tx.repository(serverCollection).withPolicy(view).exists({ filter: { id: serverId } }))) throw missing();
    if (action && !(await this.inAction(tx, access, action, serverId))) throw denied();
  }

  async capabilities(tx: DatabaseConnection, access: InventoryAccess, serverId: string) {
    const results = await Promise.all(hostAgentActions.map(async (action) => {
      const policy = await this.action(access, action);
      return policy !== undefined && await this.inAction(tx, access, policy, serverId);
    }));
    const [bind, configure, update, history] = results;
    return { bind, configure, update, history };
  }
}
