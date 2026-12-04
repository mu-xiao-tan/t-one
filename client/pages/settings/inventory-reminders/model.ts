import type { z } from 'zod';
import type { dispatchStatusSchema } from '../../../../server/providers/inventory-reminders-delivery.js';
import type { NotificationDeliveryStatus, NotificationProviderErrorCategory } from '@nocobase/app-plugin-notification/server';
import type { ReminderScanResult } from '../../../../server/providers/inventory-reminders-service.js';
import type {
  ReminderKind,
  ReminderPolicyInput,
  ReminderPolicyView,
  ReminderRule,
} from '../../../../server/providers/inventory-reminders-policy.js';

export type { ReminderKind, ReminderPolicyInput, ReminderPolicyView };
export const remindersApi = 'inventoryReminders';
export const reminderKinds = ['servers', 'domains'] as const satisfies readonly ReminderKind[];
export const reminderChannels = ['inbox', 'email'] as const satisfies readonly ReminderRule['channels'][number][];
export const reminderDirections = ['before', 'on', 'after'] as const;
export const maxReminderRules = 25;
export const maxReminderDays = 365;

export type ReminderDirection = (typeof reminderDirections)[number];
export type DraftRule = {
  id: number;
  direction: ReminderDirection;
  days: string;
  time: string;
  inbox: boolean;
  email: boolean;
};
export type DraftRules = Record<ReminderKind, DraftRule[]>;
export type RuleErrors = {
  days?: 'invalidDays' | 'duplicateDays';
  time?: 'invalidTime';
  channels?: 'chooseChannel' | 'cannotMoveEmail';
};
export type RuleErrorsByKind = Record<ReminderKind, Record<number, RuleErrors>>;

function draftRule(rule: ReminderRule, id: number): DraftRule {
  return {
    id,
    direction: rule.offsetDays < 0 ? 'before' : rule.offsetDays > 0 ? 'after' : 'on',
    days: String(Math.abs(rule.offsetDays)),
    time: rule.time,
    inbox: rule.channels.includes('inbox'),
    email: rule.channels.includes('email'),
  };
}

export function draftRules(rules: ReminderPolicyView['rules']): DraftRules {
  return {
    servers: rules.servers.map(draftRule),
    domains: rules.domains.map(draftRule),
  };
}

export function newRule(rows: readonly DraftRule[], id: number): DraftRule {
  const used = new Set(rows.map(ruleOffset));
  let offsetDays = -1;
  while (used.has(offsetDays)) offsetDays -= 1;
  return draftRule({ offsetDays, time: '09:00', channels: ['inbox'] }, id);
}

export function sameRules(draft: DraftRules, original: DraftRules): boolean {
  return reminderKinds.every((kind) => {
    const before = original[kind];
    return draft[kind].length === before.length && draft[kind].every((rule, index) => {
      const previous = before[index];
      return rule.direction === previous.direction && rule.days === previous.days &&
        rule.time === previous.time && rule.inbox === previous.inbox && rule.email === previous.email;
    });
  });
}

function ruleOffset(row: DraftRule): number | undefined {
  if (row.direction === 'on') return row.days === '0' ? 0 : undefined;
  const days = Number(row.days);
  if (!/^\d+$/u.test(row.days) || days < 1 || days > maxReminderDays) return;
  return row.direction === 'before' ? -days : days;
}

function savedEmailAt(saved: readonly ReminderRule[], offset: number): boolean {
  return saved.some(({ offsetDays, channels }) => offsetDays === offset && channels.includes('email'));
}

export function canSelectEmail(row: DraftRule, saved: readonly ReminderRule[]): boolean {
  const offset = ruleOffset(row);
  return offset !== undefined && savedEmailAt(saved, offset);
}

export function validateRules(draft: DraftRules, saved: ReminderPolicyView['rules'], emailAvailable: boolean) {
  const rules: ReminderPolicyView['rules'] = { servers: [], domains: [] };
  const errors: RuleErrorsByKind = { servers: {}, domains: {} };
  for (const kind of reminderKinds) {
    const offsets = new Set<number>();
    for (const row of draft[kind]) {
      const offsetDays = ruleOffset(row);
      const channels = reminderChannels.filter((channel) => row[channel]);
      const error: RuleErrors = {};
      if (offsetDays === undefined) error.days = 'invalidDays';
      else if (offsets.has(offsetDays)) error.days = 'duplicateDays';
      else offsets.add(offsetDays);
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(row.time)) error.time = 'invalidTime';
      if (!channels.length) error.channels = 'chooseChannel';
      else if (!emailAvailable && row.email && offsetDays !== undefined && !savedEmailAt(saved[kind], offsetDays)) {
        error.channels = 'cannotMoveEmail';
      }
      if (error.days || error.time || error.channels) errors[kind][row.id] = error;
      else if (offsetDays !== undefined) rules[kind].push({ offsetDays, time: row.time, channels });
    }
  }
  return { rules, errors, invalidKind: reminderKinds.find((kind) => Object.keys(errors[kind]).length > 0) };
}

export function validTimezone(timezone: string): boolean {
  if (!timezone || timezone.length > 80 || /^[+-]/u.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

export type StaffMember = { id: string; label: string };
export type Paged<T> = { data: T[]; meta: { hasMore: boolean } };
export type WithData<T> = { data: T };
export type DispatchStatus = z.infer<typeof dispatchStatusSchema>;
export const historyStatuses = ['pending', 'claimed', 'queued', 'accepted', 'failed', 'unknown', 'skipped'] as const satisfies readonly DispatchStatus[];
export type HistoryFilters = { kind?: ReminderKind; resource?: { id: string; label: string }; status?: DispatchStatus };
export type ScanResult = { status: ReminderScanResult['status']; events: number | null; summaries: number | null };
export type HistoryItem = {
  id: string;
  localDate: string;
  localTime: string;
  createdAt: string;
  inboxStatus: DispatchStatus | null;
  emailStatus: DispatchStatus | null;
};
export type Digest = {
  date: string;
  hasMore: boolean;
  items: { kind: ReminderKind; id: string; label: string; expiresAt: string; offsetDays: number }[];
};
export type Delivery = {
  id: string;
  channelName: string;
  provider: string;
  status: NotificationDeliveryStatus;
  attemptCount: number;
  updatedAt: string;
  nextRunAt: string | null;
  errorCategory: NotificationProviderErrorCategory | null;
};
export type HistoryDetail = Omit<Digest, 'items'> & {
  id: string;
  items: (Digest['items'][number] & { channels: ReminderRule['channels'] })[];
  channels: { channel: ReminderRule['channels'][number]; status: DispatchStatus; deliveries: (Delivery & { retryable: boolean })[] }[];
};
