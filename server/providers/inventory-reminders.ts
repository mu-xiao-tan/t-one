import { userAdministrationServiceToken } from '@nocobase/app-plugin-authentication';
import { authorizationToken } from '@nocobase/app-plugin-authorization/server';
import {
  notificationServiceToken,
  notificationTemplateRegistryToken,
  type NotificationConfig,
  type NotificationTemplateDefinition,
} from '@nocobase/app-plugin-notification/server';
import { schedulerServiceToken } from '@nocobase/app-plugin-scheduler/server/tokens';
import type { Application } from '@nocobase/app-server/application';
import type { AppIdentityConfig } from '@nocobase/app-server/config';
import { databaseManagerToken } from '@nocobase/db';
import { createServiceToken, ServiceProvider, type ServiceToken } from '@nocobase/service-provider';
import { z } from 'zod';
import { inventoryExpiryInboxKind } from '../../shared/inventory-expiry.js';
import { renderReminderEmail } from './inventory-reminders-content.js';
import { emailKind, ReminderDelivery } from './inventory-reminders-delivery.js';
import { remindersSettingsId } from './inventory-reminders-policy.js';
import { InventoryReminders } from './inventory-reminders-service.js';

const namespace = 't-one';
const targetType = 'infraBook.expiryReminders';
export const inventoryRemindersToken: ServiceToken<InventoryReminders> = createServiceToken('app/inventory-reminders');
const text = (key: string, defaultValue: string) => ({ ns: namespace, key: `inventoryReminders.${key}`, defaultValue });
const emailPreview = {
  date: '2032-02-08',
  digestUrl: 'https://example.invalid/inventory-reminders/example?channel=email',
  items: [
    { kind: 'servers', label: 'Demo Server', expiresAt: '2032-02-08', offsetDays: 0 },
    { kind: 'domains', label: 'example.invalid', expiresAt: '2032-02-11', offsetDays: -3 },
  ],
};

function renderReminderInbox(locale: string, count: number | string) {
  return locale === 'zh-CN'
    ? { title: '到期提醒摘要', body: `本次提醒共 ${count} 项资源。打开可查看名称、到期日期和提醒规则。` }
    : { title: 'Expiry reminder summary', body: `${count} ${count === 1 ? 'resource' : 'resources'} in this reminder. Open it to see names, expiry dates and reminder rules.` };
}

function template(email: boolean): NotificationTemplateDefinition {
  return {
    id: email ? emailKind : inventoryExpiryInboxKind,
    contributor: namespace,
    contributorLabel: text('inventory', 'Inventory'),
    category: text('title', 'Expiry reminders'),
    categoryKey: 'inventory-expiry',
    name: email ? text('template.emailTitle', 'Expiry reminder email') : text('template.inboxTitle', 'Expiry reminder summary'),
    trigger: text('template.trigger', 'At the configured local times, one summary per person and channel per time slot.'),
    recipients: text('template.recipients', 'Active assignees and selected staff who can read the resource.'),
    businessRule: email
      ? text('template.emailRule', 'Requires Email on the matching rule, an available channel, and a verified address with email reminders enabled. The email lists the resources the recipient could read at submission.')
      : text('template.inboxRule', 'The reminder policy must be enabled and the matching rule must select Inbox. The summary shows only resources the recipient can still read.'),
    languagePolicy: text('template.language', 'Uses the recipient’s saved language when available.'),
    locales: ['en-US', 'zh-CN'],
    variables: email ? [
      { name: 'date', description: text('template.reminderDate', 'Reminder date') },
      { name: 'items', description: text('template.items', 'All eligible resources for the email channel') },
      { name: 'digestUrl', description: text('template.digestLink', 'Private expiry reminder summary URL') },
    ] : [{ name: 'count', description: text('template.count', 'Number of resources in the summary') }],
    channels: email ? { email: 'off' } : { 'in-app': 'required' },
    ...(email ? { render: (locale: string, example: 'definition' | 'sample') => renderReminderEmail(locale,
      example === 'sample' ? emailPreview : { ...emailPreview, digestUrl: '{{digestUrl}}', items: [{ ...emailPreview.items[0], label: '{{items[].label}}' }] },
    ) } : { render: (locale: string, example: 'definition' | 'sample') => renderReminderInbox(locale, example === 'sample' ? 2 : '{{count}}') }),
    content: ({ locale, data }) => email ? renderReminderEmail(locale, data) : renderReminderInbox(locale, z.int().positive().parse(data.count)),
  };
}

export default class InventoryRemindersProvider extends ServiceProvider<Application> {
  readonly name = 'app/inventory-reminders';
  private releaseTemplates: (() => void)[] = [];

  override register(): void {
    this.app.container.singleton(inventoryRemindersToken, (container) => {
      const db = container.resolve(databaseManagerToken);
      const notification = this.app.config.get<NotificationConfig>('notification');
      const appConfig = this.app.config.get<AppIdentityConfig>('app');
      const publicOrigin = appConfig?.publicOrigin;
      const appUrl = publicOrigin ? new URL(this.app.publicBasePath || '/', publicOrigin).href.replace(/\/$/u, '') : '';
      const configured = Boolean(appUrl) && (notification?.retry?.maxAttempts ?? 1) === 1 &&
        Object.values(notification?.channels ?? {}).some((channel) =>
          channel.enabled !== false && ['email', 'smtp', 'resend'].includes(channel.type ?? channel.provider));
      return new InventoryReminders(
        db,
        container.resolve(authorizationToken),
        container.resolve(userAdministrationServiceToken),
        new ReminderDelivery(db, container.resolve(notificationServiceToken)),
        { configured, appUrl },
      );
    });
  }

  override async boot(): Promise<void> {
    const { container } = this.app;
    const authz = container.resolve(authorizationToken);
    authz.ui.sections.add({ name: 'automation', title: { key: 'nav.automation', ns: '@nocobase/app-plugin-scheduler' }, parent: 'administration', extend: true });
    authz.settings.add({
      id: remindersSettingsId,
      title: text('title', 'Expiry reminders'),
      actions: [
        { name: 'read', title: text('permission.read', 'View reminder policy and history') },
        { name: 'configure', title: text('permission.configure', 'Configure expiry reminders') },
        { name: 'retry', title: text('permission.retry', 'Retry failed inbox reminders') },
      ],
    });
    authz.ui.place({ type: 'settings', id: remindersSettingsId }, { section: 'automation' });

    const registry = container.resolve(notificationTemplateRegistryToken);
    this.releaseTemplates.push(registry.register(template(false)), registry.register(template(true)));
    const reminders = container.resolve(inventoryRemindersToken);
    const scheduler = container.resolve(schedulerServiceToken);
    scheduler.registerTarget({
      type: targetType,
      title: 'Inventory expiry reminders',
      validate: (config) => z.strictObject({}).safeParse(config).success
        ? { valid: true }
        : { valid: false, reason: 'unexpected-configuration' },
      async describe() {
        const { enabled, rules, timezone } = await reminders.policy(false);
        const times = new Set([...rules.servers, ...rules.domains].map(({ time }) => time));
        return { targetLabel: `Inventory expiry reminders · ${times.size} time slots (${timezone})`, href: '/settings/inventory-reminders', state: enabled ? 'ready' : 'disabled' };
      },
      async start() {
        const result = await reminders.scan();
        return result ? { state: 'completed', outcome: 'succeeded', result } : { state: 'skipped', reason: 'reminder-policy-not-due' };
      },
    });
    scheduler.defineSchedule({
      key: 'infraBook.expiryReminders',
      title: 'Inventory expiry reminders',
      description: 'Checks each resource type’s rules and submits a summary per eligible recipient and channel for each due local time slot.',
      schedule: { cron: '* * * * *', timezone: 'UTC' },
      target: { type: targetType, config: {} },
    });
  }

  override async shutdown(): Promise<void> {
    for (const release of this.releaseTemplates.splice(0)) release();
  }
}
