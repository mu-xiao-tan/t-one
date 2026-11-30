import { defineInboxRenderer } from '@nocobase/app-plugin-notification-in-app/client';
import { useTranslation } from '@nocobase/i18n/client';
import { BellRing } from 'lucide-react';
import { inventoryExpiryInboxKind } from '../../../../shared/inventory-expiry.js';
import { ReminderInboxBody } from './digest.js';

export const reminderInboxRenderer = defineInboxRenderer<null>({
  kinds: [inventoryExpiryInboxKind],
  namespace: 't-one',
  icon: () => BellRing,
  useWording() {
    const { t } = useTranslation();
    return {
      label: () => t('inventoryReminders.title'),
      text: ({ item }) => ({
        title: t('inventoryReminders.digest.title'),
        sentence: item.body || t('inventoryReminders.digest.inboxHint'),
      }),
      open: t('inventoryReminders.digest.title'),
    };
  },
  Body: ReminderInboxBody,
});
