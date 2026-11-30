import {
  defineMigration,
  type JsonValue,
  type MigrationContext,
  type MigrationDefinition,
} from '@nocobase/db';
import { z } from 'zod';

const policies = 'infraReminderPolicy';
const runs = 'infraReminderRuns';
const dispatches = 'infraReminderDispatches';
const events = 'infraReminderEvents';
const dayUnique = 'uq_infra_reminder_day_user';
const slotUnique = 'uq_infra_reminder_slot_user';
const dispatchForeignKey = 'fk_infra_reminder_event_dispatch';

const commonSettings = {
  enabled: z.boolean(),
  timezone: z.string(),
  receivers: z.array(z.string()),
};
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
const offset = z.int().min(-365).max(365);
function isUnique<T>(values: readonly T[]) {
  return new Set(values).size === values.length;
}

const legacySettings = z.strictObject({
  ...commonSettings,
  offsets: z.array(offset).min(1).max(25).refine(isUnique),
  time,
  emailEnabled: z.boolean(),
});
const rule = z.strictObject({
  offsetDays: offset,
  time,
  channels: z.array(z.enum(['inbox', 'email'])).min(1).max(2).refine(isUnique),
});
const ruleList = z.array(rule).max(25).refine((rules) =>
  isUnique(rules.map(({ offsetDays }) => offsetDays)),
);
const splitSettings = z.strictObject({
  ...commonSettings,
  rules: z.strictObject({ servers: ruleList, domains: ruleList }),
});

function splitPolicy(settings: unknown, id: string): JsonValue {
  const result = legacySettings.safeParse(settings);
  if (!result.success) {
    throw new Error(`Cannot migrate inventory reminder policy "${id}": invalid legacy settings.`, { cause: result.error });
  }
  const { enabled, timezone, receivers, offsets, time, emailEnabled } = result.data;
  const rules = offsets.map((offsetDays) => ({
    offsetDays,
    time,
    channels: emailEnabled ? ['inbox', 'email'] : ['inbox'],
  }));
  return { enabled, timezone, receivers, rules: { servers: rules, domains: rules } };
}

function combinePolicy(settings: unknown, id: string): JsonValue {
  const cannotCombine = `Cannot roll back inventory reminder policy "${id}": both resource kinds must use the same nonempty offsets, time, and channels, including inbox.`;
  const result = splitSettings.safeParse(settings);
  if (!result.success) throw new Error(cannotCombine, { cause: result.error });

  const { enabled, timezone, receivers, rules: { servers, domains } } = result.data;
  const first = servers[0];
  const emailEnabled = first?.channels.includes('email') ?? false;
  if (
    !first || servers.length !== domains.length ||
    [...servers, ...domains].some(({ time, channels }) =>
      time !== first.time || !channels.includes('inbox') || channels.includes('email') !== emailEnabled,
    ) ||
    domains.some(({ offsetDays }) => !servers.some((server) => server.offsetDays === offsetDays))
  ) {
    throw new Error(cannotCombine);
  }
  return { enabled, timezone, receivers, offsets: servers.map(({ offsetDays }) => offsetDays), time: first.time, emailEnabled };
}

async function preparePolicies(query: MigrationContext['query'], convert: (settings: unknown, id: string) => JsonValue) {
  const rows = await query.selectFrom(policies).select(['id', 'settings']).execute<{ id: string; settings: unknown }>();
  return rows.map(({ id, settings }) => ({ id, settings: convert(settings, id) }));
}

async function writePolicies(query: MigrationContext['query'], rows: readonly { id: string; settings: JsonValue }[]) {
  for (const { id, settings } of rows) {
    await query.updateTable(policies).set({ settings }).where('id', '=', id).execute();
  }
}

const migration: MigrationDefinition = defineMigration({
  name: '202611290007_split_inventory_reminder_rules',
  async up({ builder, query }) {
    const settings = await preparePolicies(query, splitPolicy);
    await builder.alterCollection(dispatches, (table) => {
      table.string('localTime', { length: 5 }).notNull().defaultTo('');
      table.unique(['localDate', 'localTime', 'recipientId'], { name: slotUnique });
      table.dropConstraint(dayUnique);
    });
    await builder.alterCollection(events, (table) => {
      // 旧记录以投递状态为准，不从现有策略猜测曾启用的渠道。
      table.boolean('inbox').notNull().defaultTo(true);
      table.boolean('email').notNull().defaultTo(true);
    });
    await writePolicies(query, settings);
  },
  async down({ builder, query, connection }) {
    const settings = await preparePolicies(query, combinePolicy);
    if (await query.selectFrom(dispatches).where('localTime', '!=', '').exists()) {
      throw new Error('Cannot roll back inventory reminders: dispatch history contains time slots that the legacy schema cannot retain.');
    }
    if (await query.selectFrom(events).where((eb) => eb.or([eb('inbox', '=', false), eb('email', '=', false)])).exists()) {
      throw new Error('Cannot roll back inventory reminders: event history contains individual channel selections.');
    }
    if (await query.selectFrom(runs).where('id', 'like', '%:%').exists()) {
      throw new Error('Cannot roll back inventory reminders: scan history contains time slots that the legacy scheduler cannot use.');
    }

    await builder.alterCollection(dispatches, (table) => {
      table.unique(['localDate', 'recipientId'], { name: dayUnique });
      table.dropConstraint(slotUnique);
    });
    if (connection.dialect === 'sqlite') {
      // Knex 删除列会重建被引用表；在同一迁移事务中暂时解除外键，保留关联的投递与事件。
      await builder.dropConstraint(events, dispatchForeignKey);
    }
    await builder.dropField(dispatches, 'localTime');
    await builder.alterCollection(events, (table) => {
      table.dropFields('inbox', 'email');
      if (connection.dialect === 'sqlite') {
        table.foreignKey('dispatchId', {
          name: dispatchForeignKey,
          references: { collection: dispatches, fields: ['id'] },
        });
      }
    });
    await writePolicies(query, settings);
  },
});

export default migration;
