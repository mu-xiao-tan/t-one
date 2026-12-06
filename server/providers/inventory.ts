import { randomUUID } from 'node:crypto';
import type { AppAuthorization } from '@nocobase/app-plugin-authorization/server';
import { ApiError, mutationDigest } from '@nocobase/app-server/router';
import type { AuthorizationContext } from '@nocobase/authorization/core';
import type {
  CreateMutationValues, DatabaseConnection, DatabaseManager, FilterBuilder, FilterNode, PolicyScope,
  RelationWriteNode, RepositoryPolicy, RepositoryRecord, ScopedRepository, SelectAst, UpdateMutationValues,
} from '@nocobase/db';
import { inventoryExpiryBounds } from '../../shared/inventory-expiry.js';
import { inventoryConditionOperators, inventorySortableField, type InventoryConditionGroup, type InventoryExpiryBucket } from '../../shared/inventory-query.js';
import { inventory, inventoryKinds, supportsInventoryBatch, type InventoryField, type InventoryKind } from '../../shared/inventory.js';
import { maintenanceResults, type MaintenanceInput, type MaintenanceRecord } from '../../shared/server-maintenance.js';
import { providerLogoSource } from '../../shared/provider-logo-url.js';
import { assertNoActiveHostAgents } from './host-agent-state.js';
import {
  assigneeCollection, assigneeResource, inventoryOperations, inventoryResourceId, type InventoryAction,
} from './inventory-permissions.js';
import { agentInventoryFields } from './host-agent-inventory.js';
import type { InventoryFilters } from '../routes/inventory-filter-query.js';
import {
  denied, expiryChanged, invalidField, inventoryDatabaseError, inventoryIdPattern, inventoryValues, maxBatchIds,
  missing, renewDate, userIdPattern, validDate, workbookRowError,
} from './inventory-validation.js';

export type InventoryAccess = AuthorizationContext;
export type InventoryRecord = Record<string, unknown> & {
  id: string;
  createdAt?: string | null;
  updatedAt?: string;
  relatedCounts?: Partial<Record<'servers' | 'domains', number>>;
};
export type InventoryChoices = { id: string; label: string; logoUrl?: string };

type VisibleTarget = { collection: string; label: string; policy: RepositoryPolicy; scope: true | PolicyScope };
type ReadModel = { policy: RepositoryPolicy; fields: InventoryField[]; select: SelectAst; targets: Map<string, VisibleTarget> };
type InventoryPredicate = (filter: FilterBuilder) => FilterNode;
type RelationSort = { key: string; label: string; scoped: boolean };
const dateComparisons = { eq: 'on', ne: 'notOn', gt: 'after', gte: 'notBefore', lt: 'before', lte: 'notAfter' } as const;
type WriteModel = {
  policy: RepositoryPolicy;
  view: RepositoryPolicy;
  allowed: string[];
  targets: Map<string, VisibleTarget>;
  operation: 'create' | 'update';
};
type ScalarInput = string | number | boolean | string[] | null;
type CreateInput = CreateMutationValues<Record<string, unknown>>;
type UpdateInput = UpdateMutationValues<Record<string, unknown>>;
const noWrites = { create: false, update: false, delete: false } as const;
const rowActions = ['edit', 'batchEdit', 'delete'] as const;
const choicePageSize = 25;
const maintenanceCollection = 'infraServerMaintenance';

type ProviderDestination = 'servers' | 'domains';
const providerRelations: Record<ProviderDestination, readonly string[]> = { servers: ['provider'], domains: ['registrar', 'dnsProvider'] };
const providerDestinations = ['servers', 'domains'] as const satisfies readonly ProviderDestination[];

function readableProviderRelations(kind: ProviderDestination, model: ReadModel): string[] {
  // The projected field list already excludes edges without target View or readable IDs.
  return providerRelations[kind].filter((key) => model.fields.some((field) => field.key === key));
}

function providerIdFilter(relations: readonly string[], id: string) {
  // Repository injects each edge's target scope into its own EXISTS predicate.
  return (b: FilterBuilder) => b.or(relations.map((key) => b.relation(key).some((related) => related.string('id').eq(id))));
}

function expiryPredicate(state: InventoryExpiryBucket, { today, through }: { today: string; through: string }) {
  return (b: FilterBuilder) => {
    const date = b.date('expiresAt');
    switch (state) {
      case 'today': return date.on(today);
      case 'expired': return date.before(today);
      case 'upcoming': return b.and([date.after(today), date.notAfter(through)]);
      case 'missing': return date.empty();
      case 'reminders': return b.boolean('remind').isTrue();
    }
  };
}

function idOf(record: RepositoryRecord): string {
  if (typeof record.id !== 'string') throw new Error('Inventory projection is missing its record ID.');
  return record.id;
}

function allowedColumn(node: RepositoryPolicy['read'] | RepositoryPolicy['create'] | RepositoryPolicy['update'], key: string): boolean {
  return node === true || Boolean(node && node.fields && node.fields.includes(key));
}

function idsFilter(ids: readonly string[]) {
  return (f: FilterBuilder) => f.or(ids.map((id) => f.string('id').eq(id)));
}

function dateOnly(value: unknown): string | undefined {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'string' && validDate(value.slice(0, 10))) return value.slice(0, 10);
  return undefined;
}

function relationIds(value: unknown): string[] {
  const rows: unknown[] = Array.isArray(value) ? value : value ? [value] : [];
  return rows.flatMap((row) => {
    const id: unknown = row && typeof row === 'object' ? Reflect.get(row, 'id') : undefined;
    return typeof id === 'string' ? [id] : [];
  });
}

function project(row: RepositoryRecord, fields: readonly InventoryField[]): InventoryRecord {
  const record: InventoryRecord = { id: idOf(row) };
  if (row.updatedAt instanceof Date) record.updatedAt = row.updatedAt.toISOString();
  else if (typeof row.updatedAt === 'string') record.updatedAt = row.updatedAt;
  if (row.createdAt instanceof Date) record.createdAt = row.createdAt.toISOString();
  else if (typeof row.createdAt === 'string' || row.createdAt === null) record.createdAt = row.createdAt;
  for (const { key, type, target, multiple } of fields) {
    if (!Object.hasOwn(row, key)) continue;
    const value = row[key];
    if (target) {
      const ids = relationIds(value);
      record[key] = multiple ? ids.sort() : ids[0] ?? null;
    } else if (type === 'date') record[key] = dateOnly(value) ?? null;
    else if (type === 'ips') record[key] = Array.isArray(value) ? value : [];
    else if ((type === 'number' || type === 'integer') && typeof value === 'string') record[key] = Number(value);
    else record[key] = value;
  }
  return record;
}

function maintenanceRecord(row: RepositoryRecord): MaintenanceRecord {
  const performedAt = dateOnly(row.performedAt);
  if (!performedAt || typeof row.summary !== 'string') throw new Error('Maintenance projection is incomplete.');
  const result = maintenanceResults.find((value) => value === row.result) ?? null;
  const registeredAt = row.registeredAt instanceof Date ? row.registeredAt.toISOString()
    : typeof row.registeredAt === 'string' ? row.registeredAt : null;
  return {
    id: idOf(row), performedAt, summary: row.summary, notes: typeof row.notes === 'string' ? row.notes : null,
    result, registeredAt,
    registrar: typeof row.registrarId === 'string' || typeof row.registrarName === 'string' || registeredAt !== null
      ? { name: typeof row.registrarName === 'string' ? row.registrarName : null } : null,
  };
}

export default class InventoryService {
  constructor(private readonly db: DatabaseManager, private readonly authz: AppAuthorization) {}

  private async decision(access: InventoryAccess, kind: InventoryKind, action: InventoryAction): Promise<RepositoryPolicy | undefined> {
    if (action === 'batchEdit' && !supportsInventoryBatch(kind)) return undefined;
    const id = inventoryResourceId(kind);
    const resource = { type: 'composite', id } as const;
    const decision = await access.authorize({ resource, action });
    if (decision.effect === 'deny') return undefined;
    const policy = decision.conditions?.database?.[inventory[kind].collection];
    if (!policy?.[inventoryOperations[action]]) return undefined;

    // Credential object scopes are independent of Permission Set record scopes.
    const keys = access.identity.keyScope?.objects(id);
    if (keys === undefined || keys === 'all') return policy;
    if (!keys.length || action === 'create' || action === 'import') return undefined;
    const scope = idsFilter(keys);
    const operation = inventoryOperations[action];
    return this.db.connection().repository(inventory[kind].collection).withPolicy(policy)
      .narrow({ [operation]: { scope } }).explainPolicy();
  }

  private async pageAllowed(access: InventoryAccess, kind: InventoryKind): Promise<boolean> {
    return await access.can({ resource: { type: 'page', id: inventoryResourceId(kind) }, action: 'access' });
  }

  async requireAction(access: InventoryAccess, kind: InventoryKind, action: InventoryAction): Promise<RepositoryPolicy> {
    if (!(await this.pageAllowed(access, kind))) throw denied();
    const policy = await this.decision(access, kind, action);
    if (!policy) throw denied();
    return policy;
  }

  private async target(access: InventoryAccess, target: NonNullable<InventoryField['target']>): Promise<VisibleTarget | undefined> {
    if (target === 'users') {
      const result = await access.authorize({ resource: { type: 'composite', id: assigneeResource }, action: 'view' });
      const policy = result.effect === 'deny' ? undefined : result.conditions?.database?.[assigneeCollection];
      if (!policy?.read || !allowedColumn(policy.read, 'name') || !allowedColumn(policy.read, 'id')) return undefined;
      // Active person eligibility is an additional boundary, never an account-management grant.
      const active = (f: FilterBuilder) => f.and([f.string('kind').eq('person'), f.date('disabledAt').empty(), f.date('deletedAt').empty()]);
      const person = this.db.connection().repository(assigneeCollection)
        .withPolicy(policy).narrow({ read: { scope: active, fields: ['id', 'name'] } }).explainPolicy();
      if (!person.read || person.read === true) return undefined;
      return { collection: assigneeCollection, label: 'name', policy: person, scope: person.read.scope };
    }
    const policy = await this.decision(access, target, 'view');
    const { collection, titleField: label } = inventory[target];
    if (!policy?.read || !allowedColumn(policy.read, label) || !allowedColumn(policy.read, 'id')) return undefined;
    return { collection, label, policy, scope: policy.read === true ? true : policy.read.scope };
  }

  private async targets(access: InventoryAccess, fields: readonly InventoryField[]): Promise<Map<string, VisibleTarget>> {
    const targetKinds = new Set(fields.flatMap(({ target }) => target ? [target] : []));
    const entries = await Promise.all([...targetKinds].map(async (kind) => [kind, await this.target(access, kind)] as const));
    const byKind = new Map(entries);
    const map = new Map<string, VisibleTarget>();
    for (const { key, target } of fields) {
      const choice = target && byKind.get(target);
      if (choice) map.set(key, choice);
    }
    return map;
  }

  private async readModel(access: InventoryAccess, kind: InventoryKind, action: 'view' | 'export' = 'view'): Promise<ReadModel> {
    const policy = await this.requireAction(access, kind, action);
    const view = action === 'export' ? await this.requireAction(access, kind, 'view') : undefined;
    return this.projectReadModel(access, kind, policy, view);
  }

  private async projectReadModel(access: InventoryAccess, kind: InventoryKind, policy: RepositoryPolicy, view?: RepositoryPolicy): Promise<ReadModel> {
    const { collection, fields } = inventory[kind];
    let store = this.db.connection().repository(collection).withPolicy(policy);
    if (view && view.read !== true) store = store.narrow({ read: view.read });
    const eligible = store.explainPolicy();
    const root = eligible.read;
    if (!root || !allowedColumn(root, 'id')) throw denied();
    const targets = await this.targets(access, fields);
    const projected: InventoryField[] = [];
    const scalars = ['id', ...(['createdAt', 'updatedAt'].filter((key) => allowedColumn(root, key)))];
    const relationPolicy: Record<string, { scope: true | PolicyScope; fields: string[] }> = {};
    for (const field of fields) {
      const { key, target } = field;
      if (!target) {
        if (!allowedColumn(root, key)) continue;
        scalars.push(key);
      } else {
        const visible = targets.get(key);
        if (!visible) continue;
        const existing = root === true ? true : root.relations && root.relations[key];
        if (!existing || (existing !== true && ('kind' in existing || !existing.fields.includes('id')))) continue;
        const canReadLabel = existing === true || existing.fields.includes(visible.label);
        relationPolicy[key] = { scope: visible.scope, fields: !field.multiple && canReadLabel ? ['id', visible.label] : ['id'] };
      }
      projected.push(field);
    }
    const select: SelectAst = {
      kind: 'select', version: 1,
      root: { kind: 'selection', fields: scalars, includes: Object.keys(relationPolicy).map((relation) => ({
        kind: 'include', relation, select: { kind: 'selection', fields: ['id'] },
      })) },
    };
    return { policy: store.narrow({ read: { fields: scalars, relations: relationPolicy } }).explainPolicy(), fields: projected, select, targets };
  }

  private filter(kind: InventoryKind, model: ReadModel, input: InventoryFilters) {
    const { q, expiry, enabled, expiresFrom, expiresTo, conditions } = input;
    const { fields, titleField } = inventory[kind];
    const requireField = (parameter: keyof InventoryFilters, key: string) => {
      if (!fields.some((field) => field.key === key)) throw invalidField(parameter, 'This filter is unavailable for this inventory.');
      if (!model.fields.some((field) => field.key === key)) throw denied();
    };
    const clauses: InventoryPredicate[] = [];
    // 标志既可能是地址也可能是缩略图数据，不参与关键词匹配。
    const textFields = model.fields.filter(({ key, type }) =>
      key !== 'logoUrl' && (type === 'text' || type === 'url' || type === 'multiline'),
    );
    if (q && textFields.length) clauses.push((b) => b.or(textFields.map(({ key, type }) =>
      (type === 'multiline' ? b.text(key) : b.string(key)).includes(q, { mode: 'insensitive' }),
    )));
    if (q && !textFields.length) clauses.push((b) => b.string('id').eq(''));
    for (const [parameter, key] of [['title', titleField], ['website', 'website'], ['region', 'region'], ['owner', 'owner'], ['image', 'image']] as const) {
      const value = input[parameter];
      if (value === undefined) continue;
      requireField(parameter, key);
      clauses.push((b) => b.string(key).includes(value, { mode: 'insensitive' }));
    }
    if (enabled !== undefined) {
      requireField('enabled', 'enabled');
      clauses.push((b) => enabled === 'true' ? b.boolean('enabled').isTrue() : b.boolean('enabled').isFalse());
    }
    if (expiry) {
      requireField('expiry', 'expiresAt');
      if (expiry === 'reminders') requireField('expiry', 'remind');
      clauses.push(expiryPredicate(expiry, inventoryExpiryBounds()));
    }
    if (expiresFrom !== undefined) {
      requireField('expiresFrom', 'expiresAt');
      clauses.push((b) => b.date('expiresAt').notBefore(expiresFrom));
    }
    if (expiresTo !== undefined) {
      requireField('expiresTo', 'expiresAt');
      clauses.push((b) => b.date('expiresAt').notAfter(expiresTo));
    }
    if (input.providerId !== undefined) {
      if (kind !== 'servers' && kind !== 'domains') throw invalidField('providerId', 'This filter is unavailable for this inventory.');
      const relations = readableProviderRelations(kind, model);
      if (!relations.length) throw denied();
      clauses.push(providerIdFilter(relations, input.providerId));
    }
    for (const [parameter, key] of [
      ['ownerId', 'assignee'], ['serverId', 'server'],
      ['registrarId', 'registrar'], ['dnsProviderId', 'dnsProvider'], ['domainId', 'domain'],
    ] as const) {
      const id = input[parameter];
      if (id === undefined) continue;
      requireField(parameter, key);
      // The policy on this relation already intersects its read scope with the target's scope.
      // A hidden target cannot match, just like a nonexistent ID. Write eligibility (enabled) is irrelevant here.
      clauses.push((b) => b.relation(key).some((related) => related.string('id').eq(id)));
    }
    if (conditions) clauses.push(this.advancedFilter(kind, model, conditions));
    return clauses.length ? (b: FilterBuilder) => b.and(clauses.map((clause) => clause(b))) : undefined;
  }

  private advancedFilter(kind: InventoryKind, model: ReadModel, root: InventoryConditionGroup): InventoryPredicate {
    function group({ op, conditions }: InventoryConditionGroup): InventoryPredicate {
      const predicates = conditions.map((condition): InventoryPredicate => {
        if ('conditions' in condition) return group(condition);
        const { field, op, value } = condition;
        const definition = inventory[kind].fields.find(({ key }) => key === field);
        const invalid = () => invalidField('conditions', 'A condition uses an unavailable field, operator or value.');
        if (!definition || !inventoryConditionOperators(definition).some((operator) => operator === op)) throw invalid();
        if (!model.fields.some(({ key }) => key === field)) throw denied();

        switch (op) {
          case 'contains': case 'excludes':
            return (b) => {
              const input = definition.type === 'multiline' ? b.text(field) : b.string(field);
              const options = { mode: 'insensitive' } as const;
              // 排除文本时，空值和不含关键词同样匹配。
              return op === 'contains' ? input.includes(value, options) : b.or([input.empty(), input.notIncludes(value, options)]);
            };
          case 'in': case 'notIn': {
            const pattern = definition.target === 'users' ? userIdPattern : inventoryIdPattern;
            if (!value.every((id) => pattern.test(id))) throw invalid();
            const ids = [...new Set(value)];
            const match = (b: FilterBuilder) => b.or(ids.map((id) => b.string('id').eq(id)));
            // 关系策略会先限定目标记录，因此不可读的关联和不存在的关联等价。
            return (b) => op === 'in' ? b.relation(field).some(match) : b.relation(field).none(match);
          }
          case 'is': return (b) => value ? b.boolean(field).isTrue() : b.boolean(field).isFalse();
          default: {
            if (definition.type === 'date') {
              if (typeof value !== 'string' || !validDate(value)) throw invalid();
              return (b) => b.date(field)[dateComparisons[op]](value);
            }
            if (typeof value !== 'number' || (definition.type === 'integer' && !Number.isSafeInteger(value))) throw invalid();
            return (b) => b.number(field)[op](value);
          }
        }
      });
      return (b) => b[op](predicates.map((predicate) => predicate(b)));
    }
    return group(root);
  }

  private relationSort(model: ReadModel, key: string): RelationSort | undefined {
    const target = model.targets.get(key);
    const read = model.policy.read;
    const edge = read && read !== true && read.relations && read.relations[key];
    if (!target || !edge || 'kind' in edge || !edge.fields || !edge.fields.includes(target.label)) return;
    return { key, label: target.label, scoped: edge.scope !== true };
  }

  private async scopedRelationRows(store: ScopedRepository, model: ReadModel, filter: InventoryPredicate | undefined,
    { key, label }: RelationSort, order: 'asc' | 'desc', limit: number, offset: number) {
    // NocoBase 的关联排序 SQL 不应用目标行范围。分页获取已授权的 ID 和排序值，绝不让隐藏目标参与排序。
    const select: SelectAst = {
      kind: 'select', version: 1, root: { kind: 'selection', fields: ['id'], includes: [
        { kind: 'include', relation: key, select: { kind: 'selection', fields: [label] } },
      ] },
    };
    const batchSize = 250;
    const ranked: { id: string; name: string | null }[] = [];
    let cursor: { id: string } | undefined;
    for (;;) {
      const rows = await store.findMany({ filter, select, sort: (sort) => sort.field('id').asc(), cursor, limit: batchSize });
      for (const row of rows) {
        const target = row[key];
        const name: unknown = target && typeof target === 'object' ? Reflect.get(target, label) : null;
        ranked.push({ id: idOf(row), name: typeof name === 'string' ? name : null });
      }
      if (rows.length < batchSize) break;
      cursor = { id: idOf(rows[rows.length - 1]) };
    }
    ranked.sort((a, b) => {
      if (a.name === b.name) return a.id.localeCompare(b.id);
      if (a.name === null) return 1;
      if (b.name === null) return -1;
      return (a.name < b.name ? -1 : 1) * (order === 'asc' ? 1 : -1);
    });
    const ids = ranked.slice(offset, offset + limit).map(({ id }) => id);
    const items = new Map<string, RepositoryRecord>();
    for (let start = 0; start < ids.length; start += batchSize) {
      const scope = idsFilter(ids.slice(start, start + batchSize));
      const batch = await store.findMany({ filter: filter ? (b) => b.and([filter(b), scope(b)]) : scope, select: model.select });
      for (const row of batch) items.set(idOf(row), row);
    }
    return ids.flatMap((id) => {
      const row = items.get(id);
      return row ? [row] : [];
    });
  }

  private async readRows(access: InventoryAccess, kind: InventoryKind, model: ReadModel, input: InventoryFilters, limit: number, offset?: number) {
    const connection = this.db.connection();
    const store = connection.repository(inventory[kind].collection).withPolicy(model.policy);
    const filter = this.filter(kind, model, input);
    const sortDefinition = inventory[kind].fields.find(({ key }) => key === input.sort);
    const systemSort = input.sort === 'updatedAt' || input.sort === 'createdAt';
    if (input.sort && !systemSort && (!sortDefinition || !inventorySortableField(sortDefinition))) {
      throw invalidField('sort', 'Sort by an inventory scalar or to-one related name.');
    }
    if (input.sort && (systemSort ? !allowedColumn(model.policy.read, input.sort) : !model.fields.some(({ key }) => key === input.sort))) throw denied();
    const relation = sortDefinition?.target ? this.relationSort(model, sortDefinition.key) : undefined;
    if (sortDefinition?.target && !relation) throw denied();
    const field = input.sort ?? (allowedColumn(model.policy.read, 'updatedAt') ? 'updatedAt' : 'id');
    const order = input.order ?? (field === 'updatedAt' ? 'desc' : 'asc');
    const rows = relation?.scoped ? this.scopedRelationRows(store, model, filter, relation, order, limit, offset ?? 0) : store.findMany({
      filter, select: model.select, limit, offset,
      sort: (sort) => {
        const ordered = sort.field(relation ? [relation.key, relation.label] : field);
        const primary = order === 'asc' ? ordered.asc() : ordered.desc();
        return field === 'id' ? [primary] : [primary, sort.field('id').asc()];
      },
    });
    if (offset === undefined) return { data: (await rows).map((row) => project(row, model.fields)), meta: { total: 0 } };
    const [items, total] = await Promise.all([rows, store.count({ filter })]);
    const data = items.map((row) => project(row, model.fields));
    await Promise.all([
      this.annotateActions(access, kind, data),
      kind === 'providers' ? this.annotateProviderCounts(access, data) : undefined,
    ]);
    return { data, meta: { total } };
  }

  async list(access: InventoryAccess, kind: InventoryKind, input: InventoryFilters & { page: number; pageSize: number }) {
    const model = await this.readModel(access, kind);
    return await this.readRows(access, kind, model, input, input.pageSize, (input.page - 1) * input.pageSize);
  }

  async totals(access: InventoryAccess) {
    const connection = this.db.connection();
    const result: Partial<Record<InventoryKind, number>> = {};
    await Promise.all(inventoryKinds.map(async (kind) => {
      if (!(await this.pageAllowed(access, kind))) return;
      const policy = await this.decision(access, kind, 'view');
      if (!policy?.read || !allowedColumn(policy.read, 'id')) return;
      result[kind] = await connection.repository(inventory[kind].collection).withPolicy(policy).count();
    }));
    return result;
  }

  async expiryCounts(access: InventoryAccess, kind: InventoryKind, input: InventoryFilters) {
    const model = await this.readModel(access, kind);
    if (kind !== 'servers' && kind !== 'domains') throw invalidField('kind', 'Expiry counts are only available for servers and domains.');
    const readable = (field: string) => model.fields.some(({ key }) => key === field);
    if (!readable('expiresAt') || (input.expiry === 'reminders' && !readable('remind'))) throw denied();
    const store = this.db.connection().repository(inventory[kind].collection).withPolicy(model.policy);
    const bounds = inventoryExpiryBounds();
    const base = this.filter(kind, model, { ...input, expiry: undefined });
    const count = (state: InventoryExpiryBucket) => {
      const bucket = expiryPredicate(state, bounds);
      return store.count({ filter: base ? (b) => b.and([base(b), bucket(b)]) : bucket });
    };
    const [total, upcoming, dueToday, expired, missing, reminders] = await Promise.all([
      store.count({ filter: base }),
      count('upcoming'), count('today'), count('expired'), count('missing'),
      readable('remind') ? count('reminders') : undefined,
    ]);
    return { total, upcoming, today: dueToday, expired, missing, ...(reminders === undefined ? {} : { reminders }) };
  }

  private workbookFields(model: ReadModel) {
    const fields = model.fields.map(({ key }) => key);
    if (fields.includes('assignee')) fields.push('assigneeName');
    return fields;
  }

  async exportFields(access: InventoryAccess, kind: InventoryKind) {
    return this.workbookFields(await this.readModel(access, kind, 'export'));
  }

  async exportInventory(access: InventoryAccess, kind: InventoryKind, input: InventoryFilters, limit: number, columns?: readonly string[]) {
    const model = await this.readModel(access, kind, 'export');
    const available = this.workbookFields(model);
    if (columns?.some((column) => !available.includes(column))) throw denied();
    const fields = columns === undefined ? available.filter((field) => field !== 'assigneeName') : [...columns];
    const { data: records } = await this.readRows(access, kind, model, input, limit);
    if (fields.includes('assigneeName') && records.length < limit) await this.addWorkbookAssigneeNames(model, records);
    return { fields: [...fields, 'id'], records };
  }

  private async addWorkbookAssigneeNames(model: ReadModel, records: InventoryRecord[]) {
    const target = model.targets.get('assignee');
    const read = model.policy.read;
    const edge = read && read !== true && read.relations && read.relations.assignee;
    if (!target || !edge || 'kind' in edge) return;
    const ids = [...new Set(records.flatMap(({ assignee }) => typeof assignee === 'string' ? [assignee] : []))];
    if (!ids.length) return;
    const store = this.db.connection().repository(target.collection).withPolicy(target.policy)
      .narrow({ read: { scope: edge.scope, fields: ['id', 'name'] } });
    const names = new Map<string, string>();
    // 给 SQLite 的查询参数数量保留空间，只解析导出行中可读取的负责人。
    for (let offset = 0; offset < ids.length; offset += 200) {
      const batch = ids.slice(offset, offset + 200);
      const rows = await store.findMany({ filter: idsFilter(batch), select: (select) => select.fields('id', 'name'), limit: batch.length });
      for (const row of rows) if (typeof row.name === 'string') names.set(idOf(row), row.name);
    }
    for (const record of records) {
      if (typeof record.assignee === 'string') record.assigneeName = names.get(record.assignee);
    }
  }

  async formFields(access: InventoryAccess, kind: InventoryKind) {
    const model = await this.readModel(access, kind);
    const view = model.fields.map(({ key }) => key);
    const systemFields = ['createdAt', 'updatedAt'].filter((key) => allowedColumn(model.policy.read, key));
    view.push(...systemFields);
    const sort = [...model.fields.filter((field) => inventorySortableField(field) && (!field.target || this.relationSort(model, field.key))).map(({ key }) => key), ...systemFields];
    const [create, edit, batchEdit] = await Promise.all((['create', 'edit', 'batchEdit'] as const).map(async (action) => {
      try { return (await this.writable(access, kind, action)).allowed; }
      catch (error) {
        if (error instanceof ApiError && error.status === 'PERMISSION_DENIED') return [];
        throw error;
      }
    }));
    return { view, sort, create: create ?? [], edit: edit ?? [], batchEdit: batchEdit ?? [] };
  }

  private async find(access: InventoryAccess, kind: InventoryKind, id: string, connection: DatabaseConnection): Promise<InventoryRecord> {
    const model = await this.readModel(access, kind);
    const row = await connection.repository(inventory[kind].collection).withPolicy(model.policy).findOne({ filter: { id }, select: model.select });
    if (!row) throw missing();
    return project(row, model.fields);
  }

  async get(access: InventoryAccess, kind: InventoryKind, id: string): Promise<InventoryRecord> {
    const record = await this.find(access, kind, id, this.db.connection());
    await this.annotateActions(access, kind, [record]);
    return record;
  }

  private async annotateProviderCounts(access: InventoryAccess, records: InventoryRecord[]): Promise<void> {
    if (!records.length) return;
    const connection = this.db.connection();
    const destinations = (await Promise.all(providerDestinations.map(async (kind) => {
      if (!(await this.pageAllowed(access, kind))) return;
      const policy = await this.decision(access, kind, 'view');
      if (!policy?.read || !allowedColumn(policy.read, 'id')) return;
      const model = await this.projectReadModel(access, kind, policy);
      const relations = readableProviderRelations(kind, model);
      if (!relations.length) return;
      return { kind, relations, store: connection.repository(inventory[kind].collection).withPolicy(model.policy) };
    }))).filter((destination) => destination !== undefined);
    if (!destinations.length) return;

    // Scope every count like its linked list. The OR counts each domain once,
    // and only two count queries at a time run regardless of the page size.
    for (const record of records) {
      const relatedCounts: NonNullable<InventoryRecord['relatedCounts']> = {};
      await Promise.all(destinations.map(async ({ kind, relations, store }) => {
        relatedCounts[kind] = await store.count({ filter: providerIdFilter(relations, record.id) });
      }));
      record.relatedCounts = relatedCounts;
    }
  }

  private async annotateActions(access: InventoryAccess, kind: InventoryKind, records: InventoryRecord[]): Promise<void> {
    if (!records.length) return;
    const ids = records.map(({ id }) => id);
    const allowed = await Promise.all(rowActions.map(async (action) => {
      const policy = await this.decision(access, kind, action);
      if (!policy) return new Set<string>();
      const operation = inventoryOperations[action];
      const node = policy[operation];
      if (!node) return new Set<string>();
      if (node === true || node.scope === true) return new Set(ids);
      const rows = await this.db.connection().repository(inventory[kind].collection)
        .withPolicy({ ...noWrites, read: { scope: node.scope, fields: ['id'] } })
        .findMany({ filter: idsFilter(ids), limit: ids.length });
      return new Set(rows.map(idOf));
    }));
    for (const record of records) record.allowedActions = Object.fromEntries(rowActions.map((action, index) => [action, allowed[index]?.has(record.id) ?? false]));
  }

  async choices(access: InventoryAccess, kind: InventoryKind, field: string, input: { q?: string; page: number; ids?: string[]; includeDisabled?: 'true' | 'false'; includeLogo?: 'true' | 'false' }) {
    const model = await this.readModel(access, kind);
    if (!inventory[kind].fields.some(({ key, target }) => key === field && target)) throw invalidField('field', 'This inventory field is not a relation.');
    const target = model.targets.get(field);
    const read = model.policy.read;
    const edge = read && read !== true && read.relations && read.relations[field];
    if (!target || !edge || 'kind' in edge) throw denied();
    const { q, page, ids, includeDisabled, includeLogo } = input;
    const fields = ['id', target.label];
    if (ids && includeLogo === 'true' && target.collection === inventory.providers.collection && allowedColumn(target.policy.read, 'logoUrl')) fields.push('logoUrl');
    const store = this.db.connection().repository(target.collection).withPolicy(target.policy)
      .narrow({ read: { scope: edge.scope, fields } });
    const visibleStore = !ids && includeDisabled !== 'true' && target.collection === inventory.providers.collection
      ? store.narrow({ read: { scope: (f) => f.boolean('enabled').isTrue() } })
      : store;
    const filter = q || ids ? (f: FilterBuilder) => f.and([
      ...(ids ? [idsFilter(ids)(f)] : []),
      ...(q ? [f.string(target.label).includes(q, { mode: 'insensitive' })] : []),
    ]) : undefined;
    const [rows, total] = await Promise.all([visibleStore.findMany({
      filter, select: (select) => select.fields(...fields),
      sort: (sort) => [sort.field(target.label).asc(), sort.field('id').asc()],
      limit: ids?.length ?? choicePageSize, offset: ids ? undefined : (page - 1) * choicePageSize,
    }), visibleStore.count({ filter })]);
    const data = rows.flatMap((row): InventoryChoices[] => {
      const label = row[target.label];
      if (typeof label !== 'string') return [];
      const logoUrl = providerLogoSource(row.logoUrl);
      return [{ id: idOf(row), label, ...(logoUrl ? { logoUrl } : {}) }];
    });
    return { data, meta: { total } };
  }

  private async writable(access: InventoryAccess, kind: InventoryKind, action: 'create' | 'edit' | 'batchEdit' | 'import'): Promise<WriteModel> {
    const [policy, view] = await Promise.all([
      this.requireAction(access, kind, action), this.requireAction(access, kind, 'view'),
    ]);
    const operation = inventoryOperations[action];
    const { collection, fields, titleField } = inventory[kind];
    const targets = await this.targets(access, fields);
    const node = policy[operation];
    const read = view.read;
    if (!node || !read || !allowedColumn(read, 'id')) throw denied();
    const allowed = fields.filter(({ key, target, agentManaged }) => {
      if (action === 'batchEdit' && key === titleField) return false;
      if (agentManaged) return false;
      if (kind === 'servers' && key === 'agentInventorySync' && (
        action === 'batchEdit' || action === 'import' ||
        !agentInventoryFields.every((field) => allowedColumn(node, field) && allowedColumn(read, field))
      )) return false;
      if (!target) return allowedColumn(node, key) && allowedColumn(read, key);
      return targets.has(key) && (node === true || Boolean(node.relations && node.relations[key])) &&
        (read === true || Boolean(read.relations && read.relations[key]));
    }).map(({ key }) => key);
    let store = this.db.connection().repository(collection).withPolicy(policy);
    if (operation === 'update' && read !== true) {
      store = store.narrow({ update: { scope: read.scope } });
    }
    return { policy: store.explainPolicy(), view, allowed, targets, operation };
  }

  async importFields(access: InventoryAccess, kind: InventoryKind): Promise<string[]> {
    return (await this.writable(access, kind, 'import')).allowed;
  }

  private async write(connection: DatabaseConnection, kind: InventoryKind, model: WriteModel, input: Record<string, unknown>, id?: string): Promise<string> {
    const created = id === undefined;
    const targetId = id ?? randomUUID();
    const normalized = inventoryValues(kind, input, model.allowed, created);
    const { collection, fields } = inventory[kind];
    const store = connection.repository(collection).withPolicy(model.policy);
    const node = model.policy[model.operation];
    if (!node) throw denied();
    const scalars: Record<string, ScalarInput> = { updatedAt: new Date().toISOString() };
    if (created && allowedColumn(model.policy.create, 'createdAt')) scalars.createdAt = scalars.updatedAt;
    const createRelations: Record<string, CreateInput[string]> = {};
    const updateRelations: Record<string, UpdateInput[string]> = {};
    const editedRelations = fields.filter(({ target, key }) => target && normalized.has(key));
    // Read current association keys only after binding the effective operation scope. This lets us
    // reject any replacement that would silently unlink a target hidden from this caller.
    const old = !created && editedRelations.length ? await connection.repository(collection).withPolicy({
      ...noWrites,
      read: { scope: node === true ? true : node.scope, fields: ['id'], relations: Object.fromEntries(
        editedRelations.map(({ key }) => [key, { scope: true, fields: ['id'] }]),
      ) },
    }).findOne({ filter: { id: targetId }, select: {
      kind: 'select', version: 1,
      root: { kind: 'selection', fields: ['id'], includes: editedRelations.map(({ key }) => ({
        kind: 'include', relation: key, select: { kind: 'selection', fields: ['id'] },
      })) },
    } }) : undefined;
    if (!created && editedRelations.length && !old) throw missing();
    const scopedRelations: Record<string, RelationWriteNode> = {};
    for (const { key, target, multiple } of fields) {
      const value = normalized.get(key);
      if (value === undefined) continue;
      if (!target) { scalars[key] = value; continue; }
      const visible = model.targets.get(key);
      if (!visible) throw denied();
      const prior = relationIds(old?.[key]);
      const next = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
      const check = [...new Set([...prior, ...next])];
      if (check.length) {
        const eligible = connection.repository(visible.collection).withPolicy(visible.policy);
        if (await eligible.count({ filter: idsFilter(check) }) !== check.length) {
          throw invalidField(key, 'An association target is missing or unavailable.');
        }
      }
      if (target === 'providers' && next[0] && !prior.includes(next[0])) {
        if (!(await connection.repository(visible.collection).exists({ filter: { id: next[0], enabled: true } }))) throw invalidField(key, 'Choose an enabled service provider.');
      }
      const targets = next.map((id) => ({ id }));
      if (created) {
        if (targets[0]) createRelations[key] = { connect: multiple ? targets : targets[0] };
      } else if (multiple) updateRelations[key] = { set: targets };
      else if (targets[0]) updateRelations[key] = { connect: targets[0] };
      else if (prior.length) updateRelations[key] = { disconnect: true };
      if (node !== true && node.relations && node.relations[key]) scopedRelations[key] = { ...node.relations[key], scope: visible.scope };
    }
    const scoped = node !== true && node.relations ? store.narrow({ [model.operation]: {
      relations: { ...node.relations, ...scopedRelations },
    } }) : store;
    try {
      if (created) await scoped.createOne({ values: { id: targetId, ...scalars, ...createRelations }, select: (s) => s.fields('id') });
      else await scoped.updateOne({ filter: { id: targetId }, values: { ...scalars, ...updateRelations }, select: (s) => s.fields('id') });
    } catch (error) { throw inventoryDatabaseError(error); }
    // Mutation output itself is not a View decision. Enforce visibility again on the persisted row.
    if (!(await connection.repository(collection).withPolicy(model.view).exists({ filter: { id: targetId } }))) throw missing();
    return targetId;
  }

  async save(access: InventoryAccess, kind: InventoryKind, input: Record<string, unknown>, connection: DatabaseConnection, id?: string): Promise<InventoryRecord> {
    const model = await this.writable(access, kind, id === undefined ? 'create' : 'edit');
    return await this.find(access, kind, await this.write(connection, kind, model, input, id), connection);
  }

  async batch(access: InventoryAccess, kind: InventoryKind, ids: readonly string[], input: Record<string, unknown>, connection: DatabaseConnection): Promise<{ count: number }> {
    const selected = [...new Set(ids)];
    if (selected.length === 0 || selected.length > maxBatchIds) throw invalidField('ids', 'Select between one and one hundred records.');
    const model = await this.writable(access, kind, 'batchEdit');
    for (const id of selected.sort()) await this.write(connection, kind, model, input, id);
    return { count: selected.length };
  }

  async importRows(access: InventoryAccess, kind: InventoryKind, rows: readonly { row: number; values: Record<string, unknown> }[], connection?: DatabaseConnection): Promise<{ count: number }> {
    const model = await this.writable(access, kind, 'import');
    const insert = async (transaction: DatabaseConnection) => {
      for (const row of rows) {
        try { await this.write(transaction, kind, model, row.values); }
        catch (error) { throw workbookRowError(row.row, error); }
      }
      return { count: rows.length };
    };
    return connection ? await insert(connection) : await this.db.transaction(insert);
  }

  private async deleteStore(access: InventoryAccess, kind: InventoryKind, connection: DatabaseConnection) {
    const [view, policy] = await Promise.all([this.requireAction(access, kind, 'view'), this.requireAction(access, kind, 'delete')]);
    const store = connection.repository(inventory[kind].collection).withPolicy(policy);
    return view.read && view.read !== true ? store.narrow({ delete: { scope: view.read.scope } }) : store;
  }

  private async checkServerRemoval(connection: DatabaseConnection, policy: RepositoryPolicy, ids: readonly string[]): Promise<void> {
    const write = policy.delete;
    if (!write) throw denied();
    const scope = write === true ? true : write.scope;
    const store = connection.repository(inventory.servers.collection).withPolicy({ ...noWrites, read: { scope, fields: ['id'] } });
    if (await store.count({ filter: idsFilter(ids) }) !== ids.length) throw missing();
    await assertNoActiveHostAgents(connection, ids);
  }

  async remove(access: InventoryAccess, kind: InventoryKind, id: string, connection: DatabaseConnection): Promise<{ id: string }> {
    const store = await this.deleteStore(access, kind, connection);
    if (kind === 'servers') await this.checkServerRemoval(connection, store.explainPolicy(), [id]);
    try { await store.deleteOne({ filter: { id } }); }
    catch (error) { throw inventoryDatabaseError(error); }
    return { id };
  }

  async batchRemove(access: InventoryAccess, kind: InventoryKind, ids: readonly string[], connection: DatabaseConnection): Promise<{ count: number }> {
    if (ids.length === 0 || ids.length > maxBatchIds) throw invalidField('ids', 'Select between one and one hundred records.');
    const store = await this.deleteStore(access, kind, connection);
    if (kind === 'servers') await this.checkServerRemoval(connection, store.explainPolicy(), ids);
    try {
      const { deletedCount } = await store.deleteMany({ filter: idsFilter(ids) });
      // Throw inside the receipt transaction so a partial policy match cannot commit.
      if (deletedCount !== ids.length) throw missing();
      return { count: deletedCount };
    } catch (error) { throw inventoryDatabaseError(error); }
  }

  async renew(access: InventoryAccess, kind: InventoryKind, id: string, expectedExpiresAt: string, years: number, connection: DatabaseConnection): Promise<InventoryRecord> {
    if (kind !== 'servers' && kind !== 'domains') throw invalidField('kind', 'Only servers and domain names can be renewed.');
    const model = await this.writable(access, kind, 'edit');
    if (!model.allowed.includes('expiresAt')) throw denied();
    const { collection } = inventory[kind];
    const store = connection.repository(collection).withPolicy(model.policy);
    const before = await this.find(access, kind, id, connection);
    if (before.expiresAt !== expectedExpiresAt) throw expiryChanged();
    const expiresAt = renewDate(expectedExpiresAt, years);
    const result = await store.updateMany({
      filter: (f) => f.and([f.string('id').eq(id), f.date('expiresAt').on(expectedExpiresAt)]),
      values: { expiresAt, updatedAt: new Date().toISOString() },
    });
    if (result.updatedCount !== 1) {
      const change = await this.find(access, kind, id, connection);
      if (change.expiresAt !== expectedExpiresAt) throw expiryChanged();
      throw missing();
    }
    return await this.find(access, kind, id, connection);
  }

  private async maintenanceScope(access: InventoryAccess, id: string, connection: DatabaseConnection, write: boolean): Promise<void> {
    const server = await this.find(access, 'servers', id, connection);
    if (!Object.hasOwn(server, 'notes')) throw denied();
    if (!write) return;
    const model = await this.writable(access, 'servers', 'edit');
    if (!model.allowed.includes('notes')) throw denied();
    const update = model.policy.update;
    if (!update) throw denied();
    const scope = update === true ? true : update.scope;
    if (!(await connection.repository(inventory.servers.collection).withPolicy({ ...noWrites, read: { scope, fields: ['id'] } }).exists({ filter: { id } }))) throw missing();
  }

  async listMaintenance(access: InventoryAccess, id: string, { page, pageSize }: { page: number; pageSize: number }) {
    const connection = this.db.connection();
    await this.maintenanceScope(access, id, connection, false);
    const store = connection.repository(maintenanceCollection);
    const filter = { serverId: id };
    const [rows, total] = await Promise.all([
      store.findMany({
        filter, limit: pageSize, offset: (page - 1) * pageSize,
        sort: (sort) => [sort.field('performedAt').desc(), sort.field('id').desc()],
      }),
      store.count({ filter }),
    ]);
    return { data: rows.map(maintenanceRecord), meta: { total } };
  }

  async createMaintenance(access: InventoryAccess, id: string, input: MaintenanceInput, connection: DatabaseConnection): Promise<MaintenanceRecord> {
    await this.maintenanceScope(access, id, connection, true);
    try {
      const registrarId = access.identity.principal.id;
      const user = await connection.repository(assigneeCollection).findOne({
        filter: { id: registrarId }, select: (select) => select.fields('name', 'username', 'email'),
      });
      if (!user) throw denied();
      const displayName = typeof user.name === 'string' ? user.name.trim() : '';
      // 只记录当时的显示名称；账号、邮箱不作为姓名的后备值。
      const isLoginName = [user.username, user.email].some((value) =>
        typeof value === 'string' && value.toLowerCase() === displayName.toLowerCase());
      const { record } = await connection.repository(maintenanceCollection).createOne({
        values: { id: randomUUID(), serverId: id, ...input, registrarId, registrarName: displayName && !isLoginName ? displayName : null, registeredAt: new Date() },
      });
      return maintenanceRecord(record);
    } catch (error) { throw inventoryDatabaseError(error); }
  }

  async verifyMaintenanceReplay(access: InventoryAccess, id: string, saved: MaintenanceRecord): Promise<boolean> {
    const connection = this.db.connection();
    await this.maintenanceScope(access, id, connection, true);
    const row = await connection.repository(maintenanceCollection).findOne({ filter: { serverId: id, id: saved.id } });
    return Boolean(row && mutationDigest(maintenanceRecord(row)) === mutationDigest(saved));
  }

  async replayDigest(access: InventoryAccess, kind: InventoryKind, action: InventoryAction): Promise<string> {
    const policy = await this.requireAction(access, kind, action);
    const model = await this.readModel(access, kind);
    return mutationDigest({ policy, view: model.policy });
  }

  async verifyReplay(access: InventoryAccess, kind: InventoryKind, action: InventoryAction, ids: readonly string[], saved?: InventoryRecord): Promise<boolean> {
    const connection = this.db.connection();
    try {
      if (action === 'delete') return true; // Deleted ID was in the submitted request; no historic fields are returned.
      const model = action === 'edit' || action === 'batchEdit' ? await this.writable(access, kind, action) : undefined;
      if (model && ids.length) {
        const write = model.policy.update;
        if (!write) return false;
        const scoped = connection.repository(inventory[kind].collection).withPolicy({ ...noWrites, read: {
          scope: write === true ? true : write.scope, fields: ['id'],
        } });
        if (await scoped.count({ filter: idsFilter([...new Set(ids)]) }) !== new Set(ids).size) return false;
      }
      if (!saved) return true;
      const current = await this.find(access, kind, saved.id, connection);
      return mutationDigest(current) === mutationDigest(saved);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 'PERMISSION_DENIED' || error.status === 'NOT_FOUND')) return false;
      throw error;
    }
  }

  private async activeUserAccess(userId: string): Promise<InventoryAccess | undefined> {
    const principal = { type: 'user', id: userId };
    if (!(await this.db.connection().repository(assigneeCollection).exists({ filter: (f) => f.and([
      f.string('id').eq(userId), f.string('kind').eq('person'), f.date('disabledAt').empty(), f.date('deletedAt').empty(),
    ]) }))) return undefined;
    return this.authz.for({ principal, subjects: [{ type: 'authenticated', id: '*' }, ...await this.authz.subjects.resolveFor(principal)] });
  }

  private async userRecord(userId: string, kind: InventoryKind, id: string): Promise<InventoryRecord | undefined> {
    const access = await this.activeUserAccess(userId);
    if (!access) return undefined;
    try { return await this.find(access, kind, id, this.db.connection()); }
    catch (error) {
      if (error instanceof ApiError && (error.status === 'NOT_FOUND' || error.status === 'PERMISSION_DENIED')) return undefined;
      throw error;
    }
  }

  async canUserRead(userId: string, kind: InventoryKind, id: string): Promise<boolean> {
    const row = await this.userRecord(userId, kind, id);
    return typeof row?.[inventory[kind].titleField] === 'string' &&
      ((kind !== 'servers' && kind !== 'domains') || typeof row?.expiresAt === 'string');
  }

  async readUserReminderRecord(userId: string, kind: 'servers' | 'domains', id: string): Promise<{ label: string; expiresAt: string } | undefined> {
    const row = await this.userRecord(userId, kind, id);
    const label = row?.[inventory[kind].titleField];
    const expiresAt = row?.expiresAt;
    return typeof label === 'string' && typeof expiresAt === 'string' ? { label, expiresAt } : undefined;
  }
}

export { InventoryService };
