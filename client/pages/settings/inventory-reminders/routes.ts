import {
  defineAppRoutes,
  defineSystemSettingsRoutes,
  SYSTEM_SETTINGS_CATEGORIES,
} from '@nocobase/app-client/plugins';
import { BellRing } from 'lucide-react';

export const reminderSettingsResource = { type: 'settings', id: 'infraBook.inventoryReminders' } as const;

export default defineSystemSettingsRoutes([
  {
    parent: SYSTEM_SETTINGS_CATEGORIES.automation,
    kind: 'module',
    name: 'inventoryReminderSettings',
    navigation: {
      title: 'inventoryReminders.title',
      description: 'inventoryReminders.description',
      icon: BellRing,
    },
    breadcrumb: { title: 'inventoryReminders.title' },
    children: [
      {
        name: 'inventoryReminders',
        path: '/inventory-reminders',
        authz: { resource: reminderSettingsResource, action: 'read' },
        navigation: { title: 'inventoryReminders.policy' },
        componentLoader: () => import('./index.js'),
      },
      {
        name: 'inventoryReminderHistory',
        path: '/inventory-reminders/history',
        authz: { resource: reminderSettingsResource, action: 'read' },
        navigation: { title: 'inventoryReminders.history.title' },
        componentLoader: () => import('./history.js'),
      },
    ],
  },
]);

export const inventoryReminderDetailRoutes = defineAppRoutes([
  {
    name: 'inventoryReminderDigest',
    path: '/inventory-reminders/:dispatchId',
    auth: 'required',
    // It is a private signed-in destination, not a configurable menu. The API checks owner and every record.
    authz: 'skip',
    componentLoader: () => import('./digest.js'),
  },
]);
