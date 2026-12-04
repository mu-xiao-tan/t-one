import { ApiError } from '@nocobase/app-server/router';
import type { DatabaseManager, ScopedRepository } from '@nocobase/db';
import { inventory } from '../../shared/inventory.js';
import type { InventoryAccess, InventoryService } from './inventory.js';
import { dispatchCollection, type DispatchRecord, type DispatchStatus, type ReminderDelivery } from './inventory-reminders-delivery.js';
import { reminderChannels, reminderKinds, type ReminderChannel, type ReminderKind } from './inventory-reminders-policy.js';

export const eventCollection = 'infraReminderEvents';
export const reminderPageSize = 25;

export type ReminderHistoryFilters = { kind?: ReminderKind; resourceId?: string; status?: DispatchStatus };
type ResourceFields = { id: string } & Record<string, unknown>;
export interface ReminderEvent {
  id: string;
  kind: ReminderKind;
  resourceId: string;
  expiresAt: string;
  offsetDays: number;
  inbox: boolean;
  email: boolean;
  recipientId: string;
  dispatchId: string | null;
}

type ResourceLookup = ScopedRepository<Partial<ResourceFields>> | undefined;
type ResourceStores = Record<ReminderKind, ResourceLookup>;
const eventBatchSize = 150;

export class ReminderHistory {
  constructor(private readonly db: DatabaseManager, private readonly inventory: InventoryService, private readonly delivery: ReminderDelivery) {}

  private async resourceStore(access: InventoryAccess, kind: ReminderKind): Promise<ResourceLookup> {
    const definition = inventory[kind];
    try {
      const policy = await this.inventory.requireAction(access, kind, 'view');
      const read = policy.read;
      if (read !== true && (!read || !['id', definition.titleField, 'expiresAt'].every((key) => read.fields && read.fields.includes(key)))) return;
      return this.db.repository<ResourceFields>(definition.collection).withPolicy(policy);
    } catch (error) {
      if (error instanceof ApiError && error.status === 'PERMISSION_DENIED') return;
      throw error;
    }
  }

  private async stores(access: InventoryAccess): Promise<ResourceStores> {
    const [servers, domains] = await Promise.all(reminderKinds.map((kind) => this.resourceStore(access, kind)));
    return { servers, domains };
  }

  async resources(access: InventoryAccess, kind: ReminderKind, page: number, q: string) {
    const store = await this.resourceStore(access, kind);
    if (!store) return { data: [], meta: { hasMore: false } };
    const title = inventory[kind].titleField;
    const rows = await store.findMany({
      filter: q ? (f) => f.string(title).includes(q, { mode: 'insensitive' }) : undefined,
      select: (s) => s.fields('id', title), sort: (s) => [s.field(title).asc(), s.field('id').asc()],
      limit: reminderPageSize + 1, offset: (page - 1) * reminderPageSize,
    });
    return {
      data: rows.slice(0, reminderPageSize).flatMap(({ id, [title]: label }) => typeof id === 'string' && typeof label === 'string' ? [{ id, label }] : []),
      meta: { hasMore: rows.length > reminderPageSize },
    };
  }

  private events(rows: readonly DispatchRecord[], filters: ReminderHistoryFilters) {
    let query = this.db.query().selectFrom(eventCollection).selectAll().where('dispatchId', 'in', rows.map(({ id }) => id));
    if (filters.kind) query = query.where('kind', '=', filters.kind);
    if (filters.resourceId) query = query.where('resourceId', '=', filters.resourceId);
    return query.orderBy('id', 'asc');
  }

  private async *visibleEvents(stores: ResourceStores, rows: readonly DispatchRecord[], filters: ReminderHistoryFilters = {}) {
    const owners = new Map(rows.map(({ id, recipientId }) => [id, recipientId]));
    let after: string | undefined;
    for (;;) {
      let query = this.events(rows, filters).limit(eventBatchSize);
      if (after) query = query.where('id', '>', after);
      const events = await query.execute<ReminderEvent>();
      if (!events.length) return;
      const labels = new Map<string, string>();
      await Promise.all(reminderKinds.map(async (kind) => {
        const store = stores[kind];
        const ids = [...new Set(events.flatMap((event) => event.kind === kind ? [event.resourceId] : []))];
        if (!store || !ids.length) return;
        const title = inventory[kind].titleField;
        const readable = await store.findMany({
          filter: (f) => f.or(ids.map((id) => f.string('id').eq(id))),
          select: (s) => s.fields('id', title),
        });
        for (const { id, [title]: label } of readable) if (typeof id === 'string' && typeof label === 'string') labels.set(`${kind}:${id}`, label);
      }));
      for (const event of events) {
        if (!event.dispatchId || owners.get(event.dispatchId) !== event.recipientId) continue;
        const label = labels.get(`${event.kind}:${event.resourceId}`);
        if (label !== undefined) yield { event, label };
      }
      if (events.length < eventBatchSize) return;
      after = events.at(-1)?.id;
    }
  }

  async list(access: InventoryAccess, page: number, filters: ReminderHistoryFilters) {
    const stores = await this.stores(access);
    if (filters.kind ? !stores[filters.kind] : !stores.servers && !stores.domains) {
      return { data: [], meta: { hasMore: false } };
    }
    const showSkipped = !filters.kind && !filters.resourceId && (await access.snapshot()).unrestricted;
    const data = [];
    let skip = (page - 1) * reminderPageSize;
    let after: DispatchRecord | undefined;
    for (;;) {
      let query = this.db.query().selectFrom(dispatchCollection).selectAll()
        .orderBy('createdAt', 'desc').orderBy('id', 'desc').limit(reminderPageSize);
      if (filters.kind || filters.resourceId) {
        query = query.where((eb) => {
          let events = eb.selectFrom(eventCollection).select('id').whereRef('dispatchId', '=', `${dispatchCollection}.id`);
          if (filters.kind) events = events.where('kind', '=', filters.kind);
          if (filters.resourceId) events = events.where('resourceId', '=', filters.resourceId);
          return eb.exists(events);
        });
      }
      const cursor = after;
      if (cursor) query = query.where((eb) => eb.or([
        eb('createdAt', '<', cursor.createdAt),
        eb.and([eb('createdAt', '=', cursor.createdAt), eb('id', '<', cursor.id)]),
      ]));
      const rows = await query.execute<DispatchRecord>();
      if (!rows.length) break;
      const channels = new Map<string, Set<ReminderChannel>>();
      for await (const { event } of this.visibleEvents(stores, rows, filters)) {
        if (!event.dispatchId) continue;
        let current = channels.get(event.dispatchId);
        if (!current) channels.set(event.dispatchId, current = new Set());
        for (const channel of reminderChannels) if (event[channel]) current.add(channel);
      }
      for (const row of rows) {
        const visible = channels.get(row.id);
        if (!visible?.size) continue;
        const [inbox, email] = await Promise.all(reminderChannels.map(async (channel) => {
          if (visible.has(channel)) return this.delivery.details(row, channel);
          // 只在未筛选资源时保留原有的“已跳过”；其余不可见渠道不透露实际状态。
          return showSkipped && row[`${channel}Status`] === 'skipped' ? { status: 'skipped' as const } : undefined;
        }));
        if (filters.status && inbox?.status !== filters.status && email?.status !== filters.status) continue;
        if (skip > 0) { skip--; continue; }
        if (data.length === reminderPageSize) return { data, meta: { hasMore: true } };
        data.push({
          id: row.id, localDate: row.localDate, localTime: row.localTime, createdAt: new Date(row.createdAt).toISOString(),
          inboxStatus: inbox?.status ?? null, emailStatus: email?.status ?? null,
        });
      }
      if (rows.length < reminderPageSize) break;
      after = rows.at(-1);
    }
    return { data, meta: { hasMore: false } };
  }

  async detail(access: InventoryAccess, id: string, page: number, canRetry: boolean) {
    const row = await this.db.repository<DispatchRecord>(dispatchCollection).findOne({ filter: { id } });
    if (!row) return;
    const items = [];
    const channels = new Set<ReminderChannel>();
    const stores = await this.stores(access);
    if (!stores.servers && !stores.domains) return;
    let skip = (page - 1) * reminderPageSize;
    let visibleInbox = 0;
    let hasMore = false;
    for await (const { event, label } of this.visibleEvents(stores, [row])) {
      const matching = reminderChannels.filter((channel) => event[channel]);
      if (event.inbox) visibleInbox++;
      for (const channel of matching) channels.add(channel);
      if (skip > 0) { skip--; continue; }
      if (items.length >= reminderPageSize) { hasMore = true; continue; }
      items.push({ id: event.resourceId, kind: event.kind, label, expiresAt: event.expiresAt, offsetDays: event.offsetDays, channels: matching });
    }
    if (!channels.size) return;
    const canRetryInbox = canRetry && visibleInbox > 0 && visibleInbox === await this.db.repository<ReminderEvent>(eventCollection)
      .count({ filter: { dispatchId: row.id, recipientId: row.recipientId, inbox: true } });
    const deliveries = await Promise.all([...channels].sort().map((channel) => this.delivery.details(row, channel, channel === 'inbox' && canRetryInbox)));
    // 不把接收人、消息快照或提供方原始错误带到业务侧。
    return { row, items, deliveries, hasMore };
  }

  async retryScope(access: InventoryAccess, row: DispatchRecord, channel: ReminderChannel) {
    const stores = await this.stores(access);
    let visible = 0;
    for await (const { event } of this.visibleEvents(stores, [row])) if (event[channel]) visible++;
    if (!visible) return undefined;
    const total = await this.db.repository<ReminderEvent>(eventCollection).count({ filter: { dispatchId: row.id, recipientId: row.recipientId, [channel]: true } });
    return total === visible;
  }
}
