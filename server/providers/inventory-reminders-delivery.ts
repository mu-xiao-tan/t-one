import {
  isNotificationProviderErrorCategory,
  NotificationDeliveryRetryError,
  NotificationTransportUnavailableError,
  type NotificationDeliveryStatusSnapshot,
  type NotificationService,
  type NotificationStatusSnapshot,
} from '@nocobase/app-plugin-notification/server';
import type { DatabaseManager } from '@nocobase/db';
import { z } from 'zod';
import { inventoryExpiryInboxKind } from '../../shared/inventory-expiry.js';
import type { ReminderEmailItem } from './inventory-reminders-content.js';
import { policyError, type ReminderChannel } from './inventory-reminders-policy.js';

export const emailKind = 'infraBook.inventoryExpiryEmail';
export const dispatchCollection = 'infraReminderDispatches';
export const dispatchStatusSchema = z.enum([
  'pending', 'claimed', 'queued', 'accepted', 'failed', 'unknown', 'skipped',
]);
export type DispatchStatus = z.infer<typeof dispatchStatusSchema>;
export type Channel = ReminderChannel;
type Submission =
  | { channel: 'inbox'; count: number }
  | { channel: 'email'; appUrl: string; items: readonly ReminderEmailItem[] };
export interface DispatchRecord {
  id: string;
  localDate: string;
  localTime: string;
  recipientId: string;
  createdAt: string | Date;
  inboxStatus: DispatchStatus;
  emailStatus: DispatchStatus;
  inboxClaimedAt: string | Date | null;
  emailClaimedAt: string | Date | null;
  inboxNotificationId: string | null;
  emailNotificationId: string | null;
}
const inProgress = ['claimed', 'queued'] as const;
const platformChannelTypes = { inbox: ['in-app'], email: ['email', 'smtp', 'resend'] } as const;
const claimTimeoutMs = 15 * 60_000;

export function notificationKey(id: string, channel: Channel): string {
  return `infraBook:inventoryExpiry:${id}:${channel}`;
}

function channelDeliveries(snapshot: NotificationStatusSnapshot, channel: Channel) {
  const types: readonly string[] = platformChannelTypes[channel];
  return snapshot.deliveries.filter(({ channelType }) => types.includes(channelType));
}

function statusFor(deliveries: readonly NotificationDeliveryStatusSnapshot[], channel: Channel): DispatchStatus {
  if (!deliveries.length) return channel === 'inbox' ? 'failed' : 'skipped';
  if (deliveries.some(({ status }) => status === 'unknown')) return 'unknown';
  if (deliveries.some(({ status }) => status !== 'accepted' && status !== 'failed')) return 'queued';
  return deliveries.some(({ status }) => status === 'failed') ? 'failed' : 'accepted';
}

function canRetry(delivery: NotificationDeliveryStatusSnapshot) {
  return delivery.status === 'failed' && delivery.attemptCount > 0 && delivery.error?.code !== 'RECIPIENT_UNSUPPORTED';
}

function publicDelivery(delivery: NotificationDeliveryStatusSnapshot) {
  const category = delivery.error?.category;
  return {
    id: delivery.id, channelName: delivery.channelName, provider: delivery.provider.type,
    status: delivery.status, attemptCount: delivery.attemptCount,
    updatedAt: delivery.updatedAt, nextRunAt: delivery.nextRunAt ?? null,
    errorCategory: category && isNotificationProviderErrorCategory(category) ? category : null,
  };
}

export class ReminderDelivery {
  private readonly retrying = new Set<string>();

  constructor(
    private readonly db: DatabaseManager,
    private readonly notifications: NotificationService,
  ) {}

  private async snapshot(row: DispatchRecord, channel: Channel) {
    const id = row[`${channel}NotificationId`];
    const key = notificationKey(row.id, channel);
    const snapshot = id ? await this.notifications.getNotification(id)
      : ['claimed', 'queued', 'unknown'].includes(row[`${channel}Status`]) ? await this.notifications.getByIdempotencyKey(key) : undefined;
    return snapshot?.idempotencyKey === key ? snapshot : undefined;
  }

  async details(row: DispatchRecord, channel: Channel, allowRetry = false) {
    const snapshot = await this.snapshot(row, channel);
    const deliveries = snapshot ? channelDeliveries(snapshot, channel) : [];
    return {
      channel,
      status: snapshot ? statusFor(deliveries, channel) : row[`${channel}NotificationId`] ? 'unknown' as const : row[`${channel}Status`],
      deliveries: deliveries.map((delivery) => ({ ...publicDelivery(delivery), retryable: allowRetry && canRetry(delivery) })),
    };
  }

  async retry(row: DispatchRecord, deliveryId: string, input: { attemptCount: number; updatedAt: string; reason: string }) {
    const unavailable = () => policyError('ABORTED', 'REMINDER_DELIVERY_NOT_RETRYABLE', 'The delivery can no longer be retried.');
    if (this.retrying.has(deliveryId)) throw unavailable();
    this.retrying.add(deliveryId);
    try {
      const snapshot = await this.snapshot(row, 'inbox');
      const delivery = snapshot && channelDeliveries(snapshot, 'inbox').find(({ id }) => id === deliveryId);
      if (!delivery || !canRetry(delivery) || delivery.attemptCount !== input.attemptCount || delivery.updatedAt !== input.updatedAt) throw unavailable();
      const result = await this.notifications.retryDelivery({ deliveryId, reason: input.reason });
      return publicDelivery(result);
    } catch (error) {
      if (error instanceof NotificationDeliveryRetryError || error instanceof NotificationTransportUnavailableError) throw unavailable();
      throw error;
    } finally {
      this.retrying.delete(deliveryId);
    }
  }

  async reconcile(now: Date): Promise<void> {
    const repo = this.db.repository<DispatchRecord>(dispatchCollection);
    for (const channel of ['inbox', 'email'] as const) {
      const statusField = `${channel}Status` as const;
      const claimedField = `${channel}ClaimedAt` as const;
      const rows = await repo.findMany({
        filter: (f) => f.or(inProgress.map((status) => f.string(statusField).eq(status))),
      });
      for (const row of rows) {
        const delivery = await this.notifications.getByIdempotencyKey(notificationKey(row.id, channel));
        if (delivery) {
          await this.record(row.id, channel, delivery);
        } else if (row[claimedField] && now.getTime() - new Date(row[claimedField]).getTime() >= claimTimeoutMs) {
          await repo.updateMany({
            filter: { id: row.id, [statusField]: row[statusField] },
            values: { [statusField]: 'unknown' },
          });
        }
      }
    }
  }

  async prepare(id: string, channel: Channel, now: Date): Promise<boolean> {
    const repo = this.db.repository<DispatchRecord>(dispatchCollection);
    const result = await repo.updateMany({
      filter: { id, [`${channel}Status`]: 'pending' },
      values: { [`${channel}Status`]: 'claimed', [`${channel}ClaimedAt`]: now.toISOString() },
    });
    return result.updatedCount === 1;
  }

  async skip(id: string, channel: Channel): Promise<void> {
    await this.db.repository<DispatchRecord>(dispatchCollection).updateMany({
      filter: { id, [`${channel}Status`]: 'pending' },
      values: { [`${channel}Status`]: 'skipped' },
    });
  }

  async submit(row: DispatchRecord, now: Date, submission: Submission): Promise<void> {
    const { channel } = submission;
    if (!await this.prepare(row.id, channel, now)) return;
    const key = notificationKey(row.id, channel);
    try {
      await this.notifications.notify(channel === 'inbox' ? inventoryExpiryInboxKind : emailKind, {
        idempotencyKey: key,
        to: [row.recipientId],
        source: { type: inventoryExpiryInboxKind, referenceId: row.id },
        ...(submission.channel === 'inbox'
          ? { target: { type: 'route', path: `/inventory-reminders/${row.id}` }, data: { count: submission.count } }
          : { data: {
              date: row.localDate,
              digestUrl: `${submission.appUrl}/inventory-reminders/${row.id}?channel=email`,
              items: submission.items,
            } }),
      });
    } catch {
      // A timeout/exception can follow committed submission. Only the official log can settle it.
      const snapshot = await this.notifications.getByIdempotencyKey(key);
      if (!snapshot) throw new Error('Inventory reminder submission could not be confirmed.');
      await this.record(row.id, channel, snapshot);
      return;
    }
    const snapshot = await this.notifications.getByIdempotencyKey(key);
    if (!snapshot) throw new Error('Inventory reminder submission was not found in the notification log.');
    await this.record(row.id, channel, snapshot);
  }

  private async record(id: string, channel: Channel, snapshot: NotificationStatusSnapshot): Promise<void> {
    const status = statusFor(channelDeliveries(snapshot, channel), channel);
    const statusField = `${channel}Status` as const;
    await this.db.repository<DispatchRecord>(dispatchCollection).updateMany({
      filter: (f) => f.and([
        f.string('id').eq(id),
        f.or(inProgress.map((status) => f.string(statusField).eq(status))),
      ]),
      values: { [statusField]: status, [`${channel}NotificationId`]: snapshot.notificationId },
    });
  }
}
