import { createHash, randomUUID } from 'node:crypto';
import type { UserAdministrationService } from '@nocobase/app-plugin-authentication';
import type { AppAuthorization } from '@nocobase/app-plugin-authorization/server';
import {
  isUniqueConstraintViolation,
  type DatabaseConnection,
  type DatabaseManager,
} from '@nocobase/db';
import { inventory } from '../../shared/inventory.js';
import { InventoryService, type InventoryAccess } from './inventory.js';
import { inventoryResourceId } from './inventory-permissions.js';
import type { ReminderEmailItem } from './inventory-reminders-content.js';
import {
  dispatchCollection,
  ReminderDelivery,
  type Channel,
  type DispatchRecord,
} from './inventory-reminders-delivery.js';
import { eventCollection, reminderPageSize, ReminderHistory, type ReminderEvent } from './inventory-reminders-history.js';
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

type ReminderClock = { date: string; time: string };
type PendingEvents = ReminderEvent[];
type ScanIdleStatus = 'disabled' | 'notDue' | 'alreadyScanned';
type ScanPlan = { status: ScanIdleStatus; clock: ReminderClock }
  | { status: 'planned'; clock: ReminderClock; runId: string; revision: string | null; recipients: Map<string, PendingEvents> };
export type ReminderScanResult = {
  status: ScanIdleStatus | 'planned' | 'policyChanged';
  events: number;
  summaries: number;
};
const runCollection = 'infraReminderRuns';
interface Candidate {
  id: string;
  assigneeId: string | null;
  expiresAt: string | Date;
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
  readonly history: ReminderHistory;
  private scanTail: Promise<unknown> = Promise.resolve();
  private scanning: Promise<ReminderScanResult | undefined> | undefined;

  constructor(
    private readonly db: DatabaseManager,
    private readonly authz: AppAuthorization,
    private readonly users: UserAdministrationService,
    private readonly delivery: ReminderDelivery,
    private readonly email: { configured: boolean; appUrl: string },
  ) {
    this.inventory = new InventoryService(db, authz);
    this.history = new ReminderHistory(db, this.inventory, delivery);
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

  private serializeScan<T>(run: () => Promise<T>) {
    const execution = this.scanTail.then(run);
    this.scanTail = execution.catch(() => undefined);
    return execution;
  }

  scan(now = new Date()): Promise<ReminderScanResult | undefined> {
    this.scanning ??= this.serializeScan(async () => {
      await this.delivery.reconcile(now);
      const plan = await this.prepareScan(now);
      const result = plan.status === 'planned' ? await this.db.transaction((connection) => this.commitScan(connection, plan, now)) : { status: plan.status, events: 0, summaries: 0 };
      if (result.status === 'disabled' || result.status === 'policyChanged') return;
      const progressed = await this.deliver(plan.clock.date, now);
      return result.status === 'planned' || progressed ? result : undefined;
    }).finally(() => { this.scanning = undefined; });
    return this.scanning;
  }

  manualScan(persist: (execute: (connection: DatabaseConnection) => Promise<ReminderScanResult>) => Promise<{ data: ReminderScanResult; replayed: boolean }>) {
    return this.serializeScan(async () => {
      const now = new Date();
      const plan = await this.prepareScan(now);
      const receipt = await persist((connection) => this.commitScan(connection, plan, now));
      // 只在扫描计划与回执都提交后推进已有队列，不在回执事务中调用通知服务。
      // 若通知提交无法确认，定时扫描继续核对；不得绕过原有逐渠道领取规则重新发送。
      if (!receipt.replayed && receipt.data.status !== 'disabled' && receipt.data.status !== 'policyChanged') {
        await this.delivery.reconcile(now);
        await this.deliver(plan.clock.date, now);
      }
      return receipt;
    });
  }

  private async prepareScan(now: Date): Promise<ScanPlan> {
    const { settings, revision } = await readReminderPolicy(this.db);
    const clock = reminderClock(now, settings.timezone);
    if (!settings.enabled) return { status: 'disabled', clock };
    let time: string | undefined;
    for (const kind of reminderKinds) {
      for (const rule of settings.rules[kind]) {
        if (rule.time <= clock.time && (time === undefined || rule.time > time)) time = rule.time;
      }
    }
    if (time === undefined) return { status: 'notDue', clock };
    const slot = { date: clock.date, time };
    const runId = `${slot.date}:${slot.time}`;
    if (await this.db.repository<{ id: string }>(runCollection).exists({ filter: { id: runId } })) return { status: 'alreadyScanned', clock };
    return { status: 'planned', clock: slot, runId, revision, recipients: await this.collect(settings, slot) };
  }

  private async commitScan(connection: DatabaseConnection, plan: ScanPlan, now: Date): Promise<ReminderScanResult> {
    if (plan.status !== 'planned') return { status: plan.status, events: 0, summaries: 0 };
    if ((await readReminderPolicy(connection)).revision !== plan.revision) return { status: 'policyChanged', events: 0, summaries: 0 };
    const runs = connection.repository<{ id: string }>(runCollection);
    if (await runs.exists({ filter: { id: plan.runId } })) return { status: 'alreadyScanned', events: 0, summaries: 0 };
    try {
      // 保存点使竞争失败时可安全读取获胜的扫描记录（包括 PostgreSQL）。
      await connection.transaction((tx) => tx.repository<{ id: string }>(runCollection).createOne({ values: { id: plan.runId } }));
    } catch (error) {
      if (!isUniqueConstraintViolation(error) || !await runs.exists({ filter: { id: plan.runId } })) throw error;
      return { status: 'alreadyScanned', events: 0, summaries: 0 };
    }
    let events = 0;
    let summaries = 0;
    for (const [recipient, pending] of plan.recipients) {
      const added = await this.planDispatch(connection, plan.clock, recipient, pending, now);
      if (added) { events += added; summaries++; }
    }
    return { status: 'planned', events, summaries };
  }

  private async collect(settings: ReminderPolicy, clock: ReminderClock) {
    const byRecipient = new Map<string, PendingEvents>();
    const people = new Map<string, Promise<boolean>>();
    const repository = this.db.repository<ReminderEvent>(eventCollection);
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
            let pending = byRecipient.get(recipientId);
            if (!pending) {
              pending = [];
              byRecipient.set(recipientId, pending);
            }
            pending.push({ id, kind, expiresAt, offsetDays, recipientId, resourceId: candidate.id, dispatchId: null, ...channels });
          }
        }
        after = rows.at(-1)?.id;
      }
    }
    return byRecipient;
  }

  private async planDispatch(connection: DatabaseConnection, slot: ReminderClock, recipientId: string, pending: PendingEvents, now: Date): Promise<number> {
    const events = connection.repository<ReminderEvent>(eventCollection);
    // 其他扫描可能已划入部分事件；只为仍待投递的资源创建新摘要。
    const available: { event: ReminderEvent; existing: boolean }[] = [];
    for (const event of pending) {
      const existing = await events.findOne({ filter: { id: event.id }, select: (s) => s.fields('dispatchId') });
      if (!existing?.dispatchId) available.push({ event, existing: !!existing });
    }
    if (!available.length) return 0;
    const id = randomUUID();
    await connection.repository<DispatchRecord>(dispatchCollection).createOne({ values: {
      id, localDate: slot.date, localTime: slot.time, recipientId, createdAt: now.toISOString(),
      inboxStatus: available.some(({ event }) => event.inbox) ? 'pending' : 'skipped',
      emailStatus: available.some(({ event }) => event.email) ? 'pending' : 'skipped',
    } });
    for (const { event, existing } of available) {
      if (existing) {
        const updated = await connection.query.updateTable(eventCollection).set({ dispatchId: id, inbox: event.inbox, email: event.email })
          .where('id', '=', event.id).where('dispatchId', 'is', null).execute();
        if (updated.updatedCount !== 1) throw new Error('The reminder event changed while the scan was being committed.');
      } else {
        await events.createOne({ values: { ...event, dispatchId: id } });
      }
    }
    return available.length;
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
    let skip = (page - 1) * reminderPageSize;
    for await (const item of this.visibleItems(dispatch, settings, channel)) {
      if (skip > 0) { skip--; continue; }
      if (items.length === reminderPageSize) return { date: dispatch.localDate, items, hasMore: true };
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
      const events = await (after ? query.where('id', '>', after) : query).execute<ReminderEvent>();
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

  private async recipientCanRetry(row: DispatchRecord) {
    const [user, { settings }, count] = await Promise.all([
      this.users.get(row.recipientId),
      readReminderPolicy(this.db),
      this.db.repository<ReminderEvent>(eventCollection).count({ filter: { dispatchId: row.id, recipientId: row.recipientId, inbox: true } }),
    ]);
    if (!count || !settings.enabled || user?.kind !== 'person' || user.disabledAt !== null) return false;
    let visible = 0;
    for await (const _item of this.visibleItems(row, settings, 'inbox', true)) visible++;
    return count === visible;
  }

  async historyDetail(access: InventoryAccess, id: string, page: number, canRetry: boolean) {
    const detail = await this.history.detail(access, id, page, canRetry);
    if (!detail) return;
    const { row, items, deliveries, hasMore } = detail;
    const showRetry = deliveries.some(({ deliveries }) => deliveries.some(({ retryable }) => retryable)) && await this.recipientCanRetry(row);
    return {
      id, date: row.localDate, items, hasMore,
      channels: showRetry ? deliveries : deliveries.map((channel) => ({
        ...channel, deliveries: channel.deliveries.map((delivery) => ({ ...delivery, retryable: false })),
      })),
    };
  }

  async retry(access: InventoryAccess, id: string, deliveryId: string, input: { attemptCount: number; updatedAt: string; reason: string }) {
    const row = await this.db.repository<DispatchRecord>(dispatchCollection).findOne({ filter: { id } });
    const scope = row && await this.history.retryScope(access, row, 'inbox');
    if (!row || scope === undefined) throw policyError('NOT_FOUND', 'REMINDER_DIGEST_NOT_FOUND', 'This reminder is not available.');
    if (!scope || !await this.recipientCanRetry(row)) {
      throw policyError('ABORTED', 'REMINDER_DELIVERY_NOT_RETRYABLE', 'The delivery can no longer be retried.');
    }
    return this.delivery.retry(row, deliveryId, input);
  }
}
