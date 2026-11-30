import { createHash, randomUUID } from 'node:crypto';
import type { UserAdministrationService } from '@nocobase/app-plugin-authentication';
import type { AppAuthorization } from '@nocobase/app-plugin-authorization/server';
import {
  isUniqueConstraintViolation,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import { inventory } from '../../shared/inventory.js';
import { InventoryService } from './inventory.js';
import { inventoryResourceId } from './inventory-permissions.js';
import type { ReminderEmailItem } from './inventory-reminders-content.js';
import {
  dispatchCollection,
  ReminderDelivery,
  type Channel,
  type DispatchRecord,
} from './inventory-reminders-delivery.js';
import {
  expiryDate,
  latestCandidateExpiry,
  policyError,
  reachedRule,
  readReminderPolicy,
  reminderClock,
  reminderChannels,
  reminderKinds,
  writeReminderPolicy,
  type ReminderKind,
  type ReminderPolicy,
  type ReminderPolicyInput,
  type ReminderPolicyView,
} from './inventory-reminders-policy.js';

type ReminderClock = ReturnType<typeof reminderClock>;
type PendingEvents = { ids: [string[], string[], string[]]; inbox: boolean; email: boolean };
const runCollection = 'infraReminderRuns';
const eventCollection = 'infraReminderEvents';
const channelSelections = [
  { inbox: true, email: false },
  { inbox: false, email: true },
  { inbox: true, email: true },
] as const;
const dispatchPageSize = 25;
interface Candidate {
  id: string;
  assigneeId: string | null;
  expiresAt: string | Date;
}
interface EventRecord {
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
interface DigestItem {
  kind: ReminderKind;
  id: string;
  label: string;
  expiresAt: string;
  offsetDays: number;
}

export class InventoryReminders {
  private readonly inventory: InventoryService;
  private scanning: Promise<{ events: number; summaries: number } | undefined> | undefined;

  constructor(
    private readonly db: DatabaseManager,
    private readonly authz: AppAuthorization,
    private readonly users: UserAdministrationService,
    private readonly delivery: ReminderDelivery,
    private readonly email: { configured: boolean; appUrl: string },
  ) {
    this.inventory = new InventoryService(db, authz);
  }

  async policy(showReceivers: boolean): Promise<ReminderPolicyView> {
    const { settings, revision } = await readReminderPolicy(this.db);
    return { ...settings, revision, receivers: showReceivers ? settings.receivers : null, emailAvailable: this.email.configured };
  }

  async save(input: ReminderPolicyInput, showReceivers: boolean): Promise<ReminderPolicyView> {
    const { settings: current } = await readReminderPolicy(this.db);
    const { revision, receivers, ...fields } = input;
    if (!this.email.configured && reminderKinds.some((kind) => fields.rules[kind].some((rule) =>
      rule.channels.includes('email') && !current.rules[kind].some((saved) =>
        saved.offsetDays === rule.offsetDays && saved.channels.includes('email')),
    ))) {
      throw policyError('INVALID_ARGUMENT', 'REMINDER_EMAIL_UNAVAILABLE', 'Enable a reminder email channel and configure the public application address and one delivery attempt first.');
    }
    let staff = current.receivers;
    if (receivers !== undefined) {
      const known = new Set(current.receivers);
      staff = [...new Set(receivers)].sort();
      for (const id of staff) {
        if (!known.has(id) && !await this.canSelectStaff(id)) {
          throw policyError('INVALID_ARGUMENT', 'REMINDER_STAFF_UNAVAILABLE', 'Select staff members who can read server or domain records.');
        }
      }
    }
    const settings = {
      ...fields,
      rules: {
        servers: [...fields.rules.servers].sort((a, b) => a.offsetDays - b.offsetDays),
        domains: [...fields.rules.domains].sort((a, b) => a.offsetDays - b.offsetDays),
      },
      receivers: staff,
    };
    const savedRevision = await writeReminderPolicy(this.db, revision, settings);
    return { ...settings, revision: savedRevision, receivers: showReceivers ? staff : null, emailAvailable: this.email.configured };
  }

  async staff(search: string, page: number) {
    const users = await this.users.list({ kind: 'person', status: 'enabled', search, page, pageSize: 25, sort: 'name' });
    const eligible = await Promise.all(users.items.map(async (user) => ({ user, visible: await this.hasInventoryPage(user.id) })));
    return {
      data: eligible.filter(({ visible }) => visible).map(({ user }) => ({ id: user.id, label: user.name })),
      meta: { hasMore: page * users.pageSize < users.total },
    };
  }

  async staffLabels(ids: readonly string[]) {
    if (!ids.length) return [];
    const users = await this.users.list({ kind: 'person', userIds: ids, pageSize: ids.length });
    return users.items.map(({ id, name }) => ({ id, label: name }));
  }

  private async canSelectStaff(id: string): Promise<boolean> {
    const user = await this.users.get(id);
    return Boolean(user && user.kind === 'person' && user.disabledAt === null && await this.hasInventoryPage(id));
  }

  private async hasInventoryPage(id: string): Promise<boolean> {
    const principal = { type: 'user', id };
    const subjects = [{ type: 'authenticated', id: '*' }, ...await this.authz.subjects.resolveFor(principal)];
    const auth = this.authz.for({ principal, subjects });
    for (const kind of reminderKinds) {
      const resourceId = inventoryResourceId(kind);
      if (await auth.can({ resource: { type: 'page', id: resourceId }, action: 'access' })) {
        const decision = await auth.authorize({ resource: { type: 'composite', id: resourceId }, action: 'view' });
        if (decision.effect !== 'deny' && decision.conditions?.database?.[inventory[kind].collection]?.read) return true;
      }
    }
    return false;
  }

  scan(now = new Date()): Promise<{ events: number; summaries: number } | undefined> {
    this.scanning ??= this.scanOnce(now).finally(() => { this.scanning = undefined; });
    return this.scanning;
  }

  private async scanOnce(now: Date): Promise<{ events: number; summaries: number } | undefined> {
    await this.delivery.reconcile(now);
    const { settings, revision } = await readReminderPolicy(this.db);
    const clock = reminderClock(now, settings.timezone);
    if (!settings.enabled) return undefined;
    let time: string | undefined;
    for (const kind of reminderKinds) {
      for (const rule of settings.rules[kind]) {
        if (rule.time <= clock.time && (time === undefined || rule.time > time)) time = rule.time;
      }
    }
    const result = { events: 0, summaries: 0 };
    let planned = false;
    if (time !== undefined) {
      const slot = { date: clock.date, time };
      const runId = `${slot.date}:${slot.time}`;
      const runs = this.db.repository<{ id: string }>(runCollection);
      if (!await runs.exists({ filter: { id: runId } })) {
        const recipients = await this.collect(settings, slot);
        result.events = recipients.events;
        // 发现规则修改后不再提交这次扫描；投递与扫描标记一并提交。
        if ((await readReminderPolicy(this.db)).revision !== revision) return undefined;
        try {
          await this.db.transaction(async (connection) => {
            await connection.repository<{ id: string }>(runCollection).createOne({ values: { id: runId } });
            for (const [recipient, events] of recipients.byRecipient) {
              await this.planDispatch(connection, slot, recipient, events, now);
            }
          });
          result.summaries = recipients.byRecipient.size;
          planned = true;
        } catch (error) {
          if (!isUniqueConstraintViolation(error) || !await runs.exists({ filter: { id: runId } })) throw error;
        }
      }
    }
    const progressed = await this.deliver(clock.date, now);
    return planned || progressed ? result : undefined;
  }

  private async collect(settings: ReminderPolicy, clock: ReminderClock) {
    const byRecipient = new Map<string, PendingEvents>();
    const people = new Map<string, Promise<boolean>>();
    let events = 0;
    const repository = this.db.repository<EventRecord>(eventCollection);
    for (const kind of reminderKinds) {
      const rules = settings.rules[kind];
      if (!rules.length) continue;
      const latest = latestCandidateExpiry(clock.date, rules);
      let after: string | undefined;
      for (;;) {
        const query = this.db.query().selectFrom(inventory[kind].collection)
          .select(['id', 'assigneeId', 'expiresAt'])
          .where('enabled', '=', true).where('remind', '=', true)
          .where('expiresAt', '<=', latest).orderBy('id', 'asc').limit(200);
        const rows: Candidate[] = await (after ? query.where('id', '>', after) : query).execute<Candidate>();
        if (!rows.length) break;
        for (const candidate of rows) {
          const expiresAt = expiryDate(candidate.expiresAt);
          const rule = reachedRule(clock, expiresAt, rules);
          if (!rule) continue;
          const { offsetDays } = rule;
          const channels = { inbox: rule.channels.includes('inbox'), email: rule.channels.includes('email') };
          const targets = new Set(settings.receivers);
          if (candidate.assigneeId) targets.add(candidate.assigneeId);
          for (const recipientId of targets) {
            let person = people.get(recipientId);
            if (!person) {
              person = this.users.get(recipientId).then((user) => Boolean(user && user.kind === 'person' && user.disabledAt === null));
              people.set(recipientId, person);
            }
            if (!await person) continue;
            const id = createHash('sha256').update(JSON.stringify([kind, candidate.id, expiresAt, offsetDays, recipientId])).digest('hex');
            const existing = await repository.findOne({ filter: { id }, select: (s) => s.fields('dispatchId') });
            if (existing?.dispatchId) continue;
            const permitted = await this.inventory.readUserReminderRecord(recipientId, kind, candidate.id);
            if (permitted?.expiresAt !== expiresAt) continue;
            if (!existing) {
              try {
                await repository.createOne({ values: { id, kind, expiresAt, offsetDays, recipientId, resourceId: candidate.id, dispatchId: null, ...channels } });
                events++;
              } catch (error) {
                if (!isUniqueConstraintViolation(error)) throw error;
              }
            }
            let pending = byRecipient.get(recipientId);
            if (!pending) {
              pending = { ids: [[], [], []], inbox: false, email: false };
              byRecipient.set(recipientId, pending);
            }
            pending.inbox ||= channels.inbox;
            pending.email ||= channels.email;
            const selection = channels.inbox ? (channels.email ? 2 : 0) : 1;
            pending.ids[selection].push(id);
          }
        }
        after = rows.at(-1)?.id;
      }
    }
    return { events, byRecipient };
  }

  private async planDispatch(connection: DatabaseConnection, slot: ReminderClock, recipientId: string, pending: PendingEvents, now: Date): Promise<void> {
    const id = randomUUID();
    await connection.repository<DispatchRecord>(dispatchCollection).createOne({ values: {
      id, localDate: slot.date, localTime: slot.time, recipientId, createdAt: now.toISOString(),
      inboxStatus: pending.inbox ? 'pending' : 'skipped', emailStatus: pending.email ? 'pending' : 'skipped',
    } });
    // 没有进入投递的旧事件可能源自中途中断或规则修改，以本次有效渠道为准。
    for (const [selection, channels] of channelSelections.entries()) {
      const ids = pending.ids[selection];
      for (let index = 0; index < ids.length; index += 200) {
        await connection.query.updateTable(eventCollection).set({ dispatchId: id, ...channels })
          .where('id', 'in', ids.slice(index, index + 200)).where('dispatchId', 'is', null).execute();
      }
    }
  }

  private async deliver(date: string, now: Date): Promise<boolean> {
    const dispatches = this.db.repository<DispatchRecord>(dispatchCollection);
    // Pending past-day summaries are also recoverable after downtime. Claiming is an atomic per-channel operation.
    const pending = await dispatches.findMany({
      filter: (f) => f.or([f.string('inboxStatus').eq('pending'), f.string('emailStatus').eq('pending')]),
      sort: (s) => [s.field('localDate').asc(), s.field('id').asc()],
    });
    let progressed = false;
    let failed = false;
    for (const row of pending) {
      if (row.localDate > date) break;
      const { settings } = await readReminderPolicy(this.db);
      const user = await this.users.get(row.recipientId);
      const eligible = settings.enabled && user?.kind === 'person' && user.disabledAt === null;
      for (const channel of reminderChannels) {
        if (row[`${channel}Status`] !== 'pending') continue;
        progressed = true;
        try {
          const available = channel === 'inbox' || (this.email.configured && user?.emailVerified && user.email);
          if (!eligible || !available) {
            await this.delivery.skip(row.id, channel);
            continue;
          }
          const items = this.visibleItems(row, settings, channel, true);
          if (channel === 'inbox') {
            let count = 0;
            for await (const _item of items) count++;
            if (count) {
              await this.delivery.submit(row, now, { channel, count });
              continue;
            }
          } else {
            const details: ReminderEmailItem[] = [];
            for await (const { kind, label, expiresAt, offsetDays } of items) {
              details.push({ kind, label, expiresAt, offsetDays });
            }
            if (details.length) {
              await this.delivery.submit(row, now, { channel, appUrl: this.email.appUrl, items: details });
              continue;
            }
          }
          await this.delivery.skip(row.id, channel);
        } catch {
          // 单个渠道失败不阻断同一摘要的其他渠道，已领取的投递交由通知日志核对。
          failed = true;
        }
      }
    }
    if (failed) throw new Error('One or more reminder submissions could not be confirmed.');
    return progressed;
  }

  async digest(recipientId: string, id: string, page: number, channel: Channel) {
    const [dispatch, user, { settings }] = await Promise.all([
      this.db.repository<DispatchRecord>(dispatchCollection).findOne({ filter: { id, recipientId } }),
      this.users.get(recipientId),
      readReminderPolicy(this.db),
    ]);
    if (!dispatch || dispatch[`${channel}Status`] === 'skipped' || user?.kind !== 'person' || user.disabledAt !== null) return undefined;
    const items: DigestItem[] = [];
    let skip = (page - 1) * dispatchPageSize;
    for await (const item of this.visibleItems(dispatch, settings, channel)) {
      if (skip > 0) { skip--; continue; }
      if (items.length === dispatchPageSize) return { date: dispatch.localDate, items, hasMore: true };
      items.push(item);
    }
    return { date: dispatch.localDate, items, hasMore: false };
  }

  private async *visibleItems(dispatch: DispatchRecord, settings: ReminderPolicy, channel: Channel, pending = false) {
    const { id: dispatchId, recipientId } = dispatch;
    let after: string | undefined;
    for (;;) {
      const query = this.db.query().selectFrom(eventCollection).selectAll()
        .where('dispatchId', '=', dispatchId).where('recipientId', '=', recipientId).where(channel, '=', true)
        .orderBy('id', 'asc').limit(200);
      const events: EventRecord[] = await (after ? query.where('id', '>', after) : query).execute<EventRecord>();
      if (!events.length) return;
      for (const event of events) {
        if (pending && !settings.rules[event.kind].some(({ offsetDays, channels }) =>
          offsetDays === event.offsetDays && channels.includes(channel))) continue;
        const candidate = await this.db.query().selectFrom(inventory[event.kind].collection)
          .select(['id', 'assigneeId', 'expiresAt']).where('id', '=', event.resourceId)
          .where('enabled', '=', true).where('remind', '=', true).where('expiresAt', '=', event.expiresAt)
          .executeTakeFirst<Candidate>();
        if (!candidate || (!settings.receivers.includes(recipientId) && candidate.assigneeId !== recipientId)) continue;
        const item = await this.inventory.readUserReminderRecord(recipientId, event.kind, event.resourceId);
        if (item?.expiresAt === event.expiresAt) {
          yield { ...item, kind: event.kind, id: event.resourceId, offsetDays: event.offsetDays };
        }
      }
      after = events.at(-1)?.id;
    }
  }

  async history(page: number) {
    const repo = this.db.repository<DispatchRecord>(dispatchCollection);
    const [rows, total] = await Promise.all([
      repo.findMany({ sort: (s) => [s.field('createdAt').desc(), s.field('id').desc()], offset: (page - 1) * dispatchPageSize, limit: dispatchPageSize }),
      repo.count(),
    ]);
    return {
      data: rows.map(({ id, localDate, localTime, createdAt, inboxStatus, emailStatus }) => ({ id, localDate, localTime, createdAt: new Date(createdAt).toISOString(), inboxStatus, emailStatus })),
      meta: { hasMore: page * dispatchPageSize < total },
    };
  }
}
