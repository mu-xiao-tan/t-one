import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import { databaseManagerToken, type DatabaseConnection, type RepositoryPolicy } from '@nocobase/db';
import type { Application } from '@nocobase/app-server/application';
import { inventory } from '../../shared/inventory.js';
import type { AssignableServer } from '../routes/agent-checks-schemas.js';
import { HostAgentAccess, hostAgentsResource } from './host-agent-permissions.js';
import { bindingCollection } from './host-agent-lifecycles.js';
import { targetCollection } from './host-agent-state.js';
import InventoryService, { type InventoryAccess } from './inventory.js';
import { denied, missing } from './inventory-validation.js';

const readOnly = { create: false, update: false, delete: false } as const;
const servers = inventory.servers.collection;

export function createCheckAccess(app: Application) {
  const access = new HostAgentAccess(new InventoryService(app.container.resolve(databaseManagerToken), app.container.resolve(authorizationToken)));
  return async (request: InventoryAccess, mutation = false) => {
    const view = await access.view(request);
    const configure = await access.requireAction(request, 'configure').catch((error: unknown) => {
      if (mutation || !(error instanceof Error) || !('reason' in error) || error.reason !== 'AUTHORIZATION_DENIED') throw error;
      return undefined;
    });
    const objects = request.identity.keyScope?.objects(hostAgentsResource);
    return new CheckAccess(view, configure, objects === 'all' ? undefined : objects);
  };
}

export class CheckAccess {
  constructor(private readonly view: RepositoryPolicy, private readonly configure: RepositoryPolicy | undefined,
    private readonly objects: readonly string[] | undefined) {}

  async visible(tx: DatabaseConnection, ids: readonly string[]): Promise<{ id: string; name: string | null }[]> {
    const objects = this.objects;
    const eligible = objects ? ids.filter((id) => objects.includes(id)) : ids;
    if (eligible.length === 0) return [];
    const read = this.view.read;
    const fields = read === true || Boolean(read && read.fields && read.fields.includes('name')) ? ['id', 'name'] : ['id'];
    const scoped = tx.repository(servers).withPolicy(this.view).narrow({ ...readOnly, read: { scope: true, fields } });
    const result: { id: string; name: string | null }[] = [];
    for (let offset = 0; offset < eligible.length; offset += 100) {
      const batch = eligible.slice(offset, offset + 100);
      const rows = await scoped.findMany({ filter: (f) => f.or(batch.map((id) => f.string('id').eq(id))), select: (s) => s.fields(...fields) });
      for (const { id, name } of rows) if (typeof id === 'string') result.push({ id, name: typeof name === 'string' ? name : null });
    }
    return result;
  }

  async configurableIds(tx: DatabaseConnection, ids: readonly string[]) {
    const result = new Set<string>();
    if (!this.configure || ids.length === 0) return result;
    const scoped = tx.repository(servers).withPolicy(this.configure).narrow({ ...readOnly, read: { scope: true, fields: ['id'] } });
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100);
      const rows = await scoped.findMany({ filter: (f) => f.or(batch.map((id) => f.string('id').eq(id))), select: (s) => s.fields('id') });
      for (const { id } of rows) if (typeof id === 'string') result.add(id);
    }
    return result;
  }

  async requireRecipients(tx: DatabaseConnection, ids: readonly string[]) {
    if (!this.configure) throw denied();
    if ((await this.visible(tx, ids)).length !== ids.length) throw missing();
    if ((await this.configurableIds(tx, ids)).size !== ids.length) throw denied();
  }

  async targets(tx: DatabaseConnection): Promise<AssignableServer[]> {
    if (!this.configure) return [];
    const candidates = await tx.query.selectFrom(`${targetCollection} as target`)
      .innerJoin(`${bindingCollection} as binding`, 'target.bindingId', 'binding.id')
      .where('binding.status', '=', 'active')
      .select(['target.serverId', 'binding.os']).execute<{ serverId: string; os: string | null }>();
    const visible = await this.visible(tx, candidates.map(({ serverId }) => serverId));
    const allowed = await this.configurableIds(tx, visible.map(({ id }) => id));
    const platform = new Map(candidates.map(({ serverId, os }) => [serverId, os]));
    return visible.filter(({ id }) => allowed.has(id)).map((row) => ({ ...row, os: platform.get(row.id) ?? null }));
  }
}
