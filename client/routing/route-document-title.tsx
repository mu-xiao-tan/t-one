import { useClientApplication } from '@nocobase/app-client';
import { INBOX_ROUTE_ID } from '@nocobase/app-plugin-notification-in-app/client';
import { INVITE_ROUTE_ID } from '@nocobase/app-plugin-users/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect } from 'react';

import { DEFAULT_APP_TITLE } from '../config/app.js';
import { useRouteAccess, useRouteTrail } from './route-context.js';
import { routeKey } from './route-navigation.js';

// 不为没有菜单或面包屑的页面添加可见导航；复用其所属语言包的现有文案。
const pageTitles = new Map([
  ['t-one:inventoryReminderDigest', 'inventoryReminders.digest.title'],
  [INBOX_ROUTE_ID, 'inbox.title'],
  [INVITE_ROUTE_ID, 'accept.title'],
]);

export function RouteDocumentTitle(): null {
  const { t } = useTranslation();
  const { config } = useClientApplication();
  const trail = useRouteTrail();
  const { denied, loading } = useRouteAccess();
  const configuredTitle = config?.get<unknown>('app.title');
  const configured =
    typeof configuredTitle === 'string' ? configuredTitle.trim() : '';
  const brand =
    configured && configured !== DEFAULT_APP_TITLE
      ? configured
      : t('app.title', { defaultValue: DEFAULT_APP_TITLE });
  let page: string | undefined;
  // 不在权限检查期间显示受限页面的标题，也不把记录名或 ID 写入标签页。
  if (!loading) {
    if (trail.some(({ route }) => denied.has(routeKey(route)))) {
      page = t('status.denied', { defaultValue: 'Access denied' });
    } else {
      for (let index = trail.length - 1; index >= 0; index--) {
        const { route } = trail[index];
        const key =
          route.presentation?.title ??
          route.breadcrumb?.title ??
          (route.componentLoader
            ? (route.navigation?.title ?? pageTitles.get(route.id))
            : undefined);
        if (!key) continue;
        page = t(key, {
          ns: route.presentation?.namespace ?? route.packageName,
          defaultValue: key,
        });
        break;
      }
    }
  }
  const title = page && page !== brand ? `${page} · ${brand}` : brand;
  useEffect(() => {
    const previousTitle = document.title;
    return () => {
      document.title = previousTitle;
    };
  }, []);
  useEffect(() => {
    document.title = title;
  }, [title]);
  return null;
}
