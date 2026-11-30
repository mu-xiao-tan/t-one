# Notifications

通知插件拥有原生通知中心（`/settings/notifications`）、个人通知偏好（`/me/notifications`）和站内信（`/inbox`），含顶栏按钮。原生通知中心同时管理通道、通知种类、投递日志以及试发和重试，按[设置分层](settings.md)仅向 ROOT 开放。个人通知偏好和站内信仍按本人隔离；浏览器推送插件注册后才在个人页面提供设备设置。T-One 的到期提醒规则与历史由应用设置独立授权，计划任务沿用 Scheduler 授权，不纳入原生通知中心。

Send to people with `notify(kind, { to: userIds, data, target, idempotencyKey })` from the notification service after registering the kind with its channel policies; read the installed Notification Skill's `references/template-directory.md` for kind registration, previews and coverage. Keep `send()` for addresses that are not users, such as an operations group or an external mailbox.

Customize in this order: plugin options (such as `notificationInApp({ headerButton: false })`), then the plugins' extension points (entry renderers and pending sources for the inbox, channel type views and personal sections for the settings pages), and only then `routeComponentOverrides` with the route id of the page to replace: `@nocobase/app-plugin-notification-in-app:inbox`, `@nocobase/app-plugin-notification:notificationSettings` or `@nocobase/app-plugin-notification:notificationPreferences`.

For an existing application, follow the installed upgrade Skill's version-selected workflow and `references/notification-template-upgrade.md`: delete the copied inbox block, the inbox page and the notification template page with its routes, register the plugins, and move any custom inbox renderer or source into the extension points. Retain custom kinds, grants and data.
