import { useSyncServerLocale } from '@nocobase/app-plugin-i18n/client';
import {
  Fragment,
  useMemo,
  type ComponentProps,
  type ReactElement,
} from 'react';
import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import { Outlet, useLocation } from 'react-router';

import { BrandWatermark } from '#components/brand-watermark';
import { Breadcrumbs } from '#components/breadcrumbs';

import { PersonalSettingsDialog } from '../routing/personal-settings-dialog.js';
import { RouteTreeProvider } from '../routing/route-context.js';
import { RouteDocumentTitle } from '../routing/route-document-title.js';
import { RouteLeaveBoundary } from '../routing/route-leave-boundary.js';

import {
  AppAsideOutlet,
  AppLayoutProviders,
  PageBreadcrumbProvider,
  PersonalSettingsBackground,
  usePersonalSettingsNavigation,
} from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { LayoutHeader } from './components/layout-header.js';
import {
  AppSidebar,
  AppSidebarProvider,
  AppSidebarToggle,
} from './components/app-sidebar.js';
import { AppSidebarFooter } from './components/sidebar-footer.js';
import { NavigationMenu } from './components/navigation-menu.js';
import { HeaderActions } from './components/header-actions.js';
import { SettingsBack } from './components/settings-back.js';
import { PersonalSettingsIdentity } from './components/personal-settings-identity.js';
import { InventoryTotalsProvider } from '../pages/inventory/totals.js';
import { useInventoryTotals } from '../pages/inventory/totals-context.js';
import {
  buildPersonalSettingsNavigation,
  buildSettingsNavigation,
  useRouteNavigation,
  selectedNavigationId,
} from '../routing/route-navigation.js';
import { SETTINGS_HOME } from '#lib/navigation-transform';
import {
  isPersonalSettingsPath,
  isSettingsPath,
  useRememberSettingsReturn,
  withSettingsShell,
} from '../routing/settings-shell.js';

export interface AppLayoutProps {
  readonly routes: readonly AppClientRegisteredRoute[];
}

export function AppLayout({
  routes: registered,
}: AppLayoutProps): ReactElement {
  // The browser decides what it renders; this tells the server the same language so its messages match.
  useSyncServerLocale();

  const { t } = useTranslation();
  const { pathname } = useLocation();
  // The router already gathers settings pages under the Settings group; a layout given the registered routes does too.
  const routes = useMemo(() => withSettingsShell(registered), [registered]);
  const { items, denied, loading } = useRouteNavigation(routes);
  const access = useMemo(() => ({ denied, loading }), [denied, loading]);
  const hasPersonalSettings = routes.some(
    (route) => route.surface === 'personalSettings',
  );
  const { isOpen: personalSettingsOpen } = usePersonalSettingsNavigation();
  const Background = hasPersonalSettings
    ? PersonalSettingsBackground
    : Fragment;
  const inPersonalSettings =
    hasPersonalSettings && isPersonalSettingsPath(pathname);
  const inSystemSettings =
    routes.some((route) => route.surface === 'systemSettings') &&
    isSettingsPath(pathname);
  const inSettings = inSystemSettings || inPersonalSettings;
  const settingsItems = useMemo(
    () =>
      !inSettings || loading
        ? []
        : inPersonalSettings
          ? buildPersonalSettingsNavigation(routes, denied)
          : buildSettingsNavigation(routes, denied),
    [inSettings, inPersonalSettings, loading, routes, denied],
  );
  const menuItems = inSettings
    ? settingsItems
    : items.filter((item) => item.route.name !== SETTINGS_HOME);
  const selectedKey = selectedNavigationId(
    routes,
    pathname,
    denied,
    inSettings ? settingsItems : undefined,
  );
  const navigationLabel = inPersonalSettings
    ? t('settings.personal.navigation')
    : inSettings
      ? t('settings.navigation', { defaultValue: 'Settings navigation' })
      : t('navigation.label', { defaultValue: 'Application navigation' });
  const hasInventory = items.some(
    ({ route }) => route.name === 'inventoryNavigation',
  );

  return (
    // The shell owns the business route tree used by its pages and navigation; the plugins' layout providers (such as
    // the Agent panel's) wrap all of it, so the header, the pages and the asides share them.
    <AppLayoutProviders>
      <InventoryTotalsProvider enabled={!loading && hasInventory}>
        <RouteTreeProvider routes={routes} access={access}>
          {!(hasPersonalSettings && personalSettingsOpen) && (
            <RouteDocumentTitle />
          )}
          <PageBreadcrumbProvider>
            <AppSidebarProvider>
              <AppSidebar label={navigationLabel} footer={<AppSidebarFooter />}>
                {inSettings ? <SettingsBack /> : null}
                {inPersonalSettings ? <PersonalSettingsIdentity /> : null}
                <AppNavigationMenu
                  items={menuItems}
                  label={navigationLabel}
                  selectedKey={selectedKey}
                />
              </AppSidebar>
              <div className='flex min-w-0 flex-1 flex-col'>
                <LayoutHeader className='sticky top-0 z-40 justify-between'>
                  <div className='flex min-w-0 items-center gap-3'>
                    <AppSidebarToggle />
                    <div className='h-5 w-px shrink-0 bg-border' />
                    {/* The current page's trail: the route tree's, or the one the page declares (`usePageBreadcrumb`). */}
                    <Breadcrumbs denied={denied} />
                  </div>
                  <HeaderActions />
                </LayoutHeader>
                {/* The content row: the page, and beside it the asides plugins register (such as the Agent panel),
                    which take the width they need while the page narrows. */}
                <div className='relative flex min-h-0 flex-1'>
                  <main className='app-brand-surface relative isolate min-h-0 min-w-0 flex-1 overflow-hidden'>
                    {/* 首页横幅已在右侧留出独立标志区，不叠加外壳水印。 */}
                    {pathname !== '/' && <BrandWatermark className='-z-10' />}
                    {/* main only positions; the page scrolls in here, so a child page layer laid over main is neither
                        moved by the page's scrolling nor stretched by its height. */}
                    <div className='h-full overflow-y-auto'>
                      <Background>
                        <RememberSettingsReturn inSettings={inSettings} />
                        <RouteLeaveBoundary hidden={loading}>
                          <Outlet />
                        </RouteLeaveBoundary>
                      </Background>
                    </div>
                  </main>
                  <AppAsideOutlet />
                </div>
              </div>
              {hasPersonalSettings && <PersonalSettingsDialog />}
            </AppSidebarProvider>
          </PageBreadcrumbProvider>
        </RouteTreeProvider>
      </InventoryTotalsProvider>
    </AppLayoutProviders>
  );
}

function AppNavigationMenu(props: ComponentProps<typeof NavigationMenu>) {
  const totals = useInventoryTotals();
  return (
    <NavigationMenu
      {...props}
      totals={{ ...totals, 'service-providers': totals.providers }}
    />
  );
}

function RememberSettingsReturn({
  inSettings,
}: {
  readonly inSettings: boolean;
}): null {
  // The layout's own answer for this location, so a page the application owns under a disabled surface is remembered.
  useRememberSettingsReturn(() => inSettings);
  return null;
}
