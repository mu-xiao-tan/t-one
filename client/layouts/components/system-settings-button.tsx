import { useTranslation } from '@nocobase/i18n/client';
import { Settings } from 'lucide-react';
import type { MouseEventHandler } from 'react';
import { Link, useLocation } from 'react-router';
import { buttonVariants } from '#components/ui/button';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '#components/ui/tooltip';
import { SETTINGS_HOME } from '#lib/navigation-transform';
import { useRouteAccess, useRouteTree } from '../../routing/route-context.js';
import {
  buildRouteNavigation,
  routeKey,
} from '../../routing/route-navigation.js';
import { isSettingsPath } from '../../routing/settings-shell.js';

/** 顶栏和侧栏页脚共用设置首页和权限判断，只由调用方指定入口样式。 */
export function SystemSettingsButton({
  className,
  onClick,
  tooltipSide = 'bottom',
}: {
  readonly className?: string;
  readonly onClick?: MouseEventHandler<HTMLAnchorElement>;
  readonly tooltipSide?: 'top' | 'bottom';
}) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  const { denied, loading } = useRouteAccess();
  const routes = useRouteTree();
  if (loading) return null;
  const entry = buildRouteNavigation(routes, denied).find(
    (item) => item.route.name === SETTINGS_HOME,
  );
  if (!entry || denied.has(routeKey(entry.route))) return null;
  const active = isSettingsPath(pathname);
  return (
    <Tooltip>
      <TooltipTrigger
        render={<Link to={entry.route.path} onClick={onClick} />}
        className={
          className ??
          buttonVariants({
            variant: active ? 'secondary' : 'ghost',
            size: 'icon',
          })
        }
        aria-current={active ? 'location' : undefined}
        aria-label={t('settings.title')}
      >
        <Settings aria-hidden='true' />
      </TooltipTrigger>
      <TooltipContent side={tooltipSide}>{t('settings.title')}</TooltipContent>
    </Tooltip>
  );
}
