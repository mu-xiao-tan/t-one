import type { NotificationConfig } from '@nocobase/app-plugin-notification/server';
import { defineMailChannelsConfig } from '@nocobase/app-plugin-notification-providers/config';
import type { AppConfigFactory } from '@nocobase/app-server/config';

const notification: AppConfigFactory<NotificationConfig> = defineMailChannelsConfig<NotificationConfig>({
  defaults: { channels: { inbox: { provider: 'in-app' } } },
});

export default notification;
