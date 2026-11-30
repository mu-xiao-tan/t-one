import { randomUUID } from 'node:crypto';
import { ApiError } from '@nocobase/app-server/router';
import { isUniqueConstraintViolation, type DatabaseConnection } from '@nocobase/db';
import { z } from 'zod';

export const remindersSettingsId = 'infraBook.inventoryReminders';
export const reminderKindSchema = z.enum(['servers', 'domains']);
export type ReminderKind = z.infer<typeof reminderKindSchema>;
export const reminderKinds = reminderKindSchema.options;
export const reminderChannels = ['inbox', 'email'] as const;
export type ReminderChannel = (typeof reminderChannels)[number];

const maxOffset = 365;
const timeZone = z.string().trim().min(1).max(80).refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return !value.startsWith('+') && !value.startsWith('-');
  } catch {
    return false;
  }
}, 'Use an IANA time zone.');
const staffIds = z.array(z.string().trim().min(1).max(191)).max(100);
const rule = z.strictObject({
  offsetDays: z.int().min(-maxOffset).max(maxOffset),
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
  channels: z.array(z.enum(reminderChannels)).min(1).max(2)
    .refine((entries) => new Set(entries).size === entries.length, 'Select each channel only once.'),
});
export type ReminderRule = z.infer<typeof rule>;
const ruleList = z.array(rule).max(25)
  .refine((entries) => new Set(entries.map(({ offsetDays }) => offsetDays)).size === entries.length,
    'Use each day offset only once per resource type.');
export const reminderPolicyFields = z.strictObject({
  enabled: z.boolean(),
  timezone: timeZone,
  rules: z.strictObject({ servers: ruleList, domains: ruleList }),
});
export const reminderPolicyInput = reminderPolicyFields.extend({
  revision: z.uuid().nullable(),
  receivers: staffIds.optional(),
}).refine(({ enabled, rules }) => !enabled || rules.servers.length + rules.domains.length > 0,
  { path: ['rules'], message: 'Add at least one reminder rule before enabling reminders.' });
export const reminderPolicyView = reminderPolicyFields.extend({
  revision: z.uuid().nullable(),
  receivers: staffIds.nullable(),
  emailAvailable: z.boolean(),
});
export type ReminderPolicyInput = z.infer<typeof reminderPolicyInput>;
export type ReminderPolicyView = z.infer<typeof reminderPolicyView>;
export type ReminderPolicy = z.infer<typeof reminderPolicyFields> & { receivers: string[] };
interface PolicyRecord { id: string; revision: string; settings: ReminderPolicy }
const policyId = 'global';
const policyCollection = 'infraReminderPolicy';
const defaultRules = [-30, -3, 0, 3].map((offsetDays): ReminderRule => ({ offsetDays, time: '09:00', channels: ['inbox'] }));
const defaults: ReminderPolicy = {
  enabled: false,
  rules: { servers: defaultRules, domains: defaultRules },
  timezone: 'Asia/Shanghai',
  receivers: [],
};

export function policyError(
  status: 'INVALID_ARGUMENT' | 'ABORTED' | 'NOT_FOUND' | 'PERMISSION_DENIED',
  reason: string,
  message: string,
): ApiError {
  return new ApiError({ status, reason, domain: 'inventoryReminders', message });
}

function conflict(): ApiError {
  return policyError('ABORTED', 'REMINDER_POLICY_CHANGED', 'The reminder policy has changed.');
}

export async function readReminderPolicy(db: Pick<DatabaseConnection, 'repository'>) {
  const row = await db.repository<PolicyRecord>(policyCollection).findOne({ filter: { id: policyId } });
  return { revision: row?.revision ?? null, settings: row?.settings ?? defaults };
}

export async function writeReminderPolicy(
  db: Pick<DatabaseConnection, 'repository'>,
  expected: string | null,
  settings: ReminderPolicy,
): Promise<string> {
  const revision = randomUUID();
  const repo = db.repository<PolicyRecord>(policyCollection);
  if (expected === null) {
    try {
      await repo.createOne({ values: { id: policyId, revision, settings } });
    } catch (error) {
      if (isUniqueConstraintViolation(error)) throw conflict();
      throw error;
    }
  } else {
    const result = await repo.updateMany({
      filter: { id: policyId, revision: expected },
      values: { revision, settings },
    });
    if (result.updatedCount !== 1) throw conflict();
  }
  return revision;
}

export function reminderClock(now: Date, timezone: string): { date: string; time: string } {
  const fields: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)) fields[part.type] = part.value;
  return { date: `${fields.year}-${fields.month}-${fields.day}`, time: `${fields.hour}:${fields.minute}` };
}

const dayMs = 86_400_000;

function dayNumber(date: string): number {
  return Date.parse(`${date}T00:00:00Z`) / dayMs;
}

/** 停机恢复只处理最近已到达的提醒点，不补齐已错过的每一条。 */
export function reachedRule(
  clock: { date: string; time: string }, expiry: string, rules: readonly ReminderRule[],
): ReminderRule | undefined {
  const elapsed = dayNumber(clock.date) - dayNumber(expiry);
  let latest: ReminderRule | undefined;
  for (const entry of rules) {
    if ((entry.offsetDays < elapsed || (entry.offsetDays === elapsed && entry.time <= clock.time)) &&
      (!latest || entry.offsetDays > latest.offsetDays)) latest = entry;
  }
  return latest;
}

export function latestCandidateExpiry(date: string, rules: readonly ReminderRule[]): string {
  let firstOffset = maxOffset;
  for (const { offsetDays } of rules) firstOffset = Math.min(firstOffset, offsetDays);
  return new Date((dayNumber(date) - firstOffset) * dayMs).toISOString().slice(0, 10);
}

export function expiryDate(value: string | Date): string {
  return (value instanceof Date ? value.toISOString() : value).slice(0, 10);
}
