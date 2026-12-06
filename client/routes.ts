import dataBackupRoutes from './pages/settings/data-backup/routes.js';
import databaseExplorerRoutes from './pages/settings/database-explorer/routes.js';
import { Activity, Building2, ChartLine, ClipboardList, Container, Globe, Home, Layers, LayoutDashboard, Network, Server } from 'lucide-react';
import personalSettingsRoutes from './pages/me/routes.js';
import hostAgentSettingsRoutes from './pages/settings/host-agents/routes.js';
import inventoryRemindersRoutes, { inventoryReminderDetailRoutes } from './pages/settings/inventory-reminders/routes.js';
import workflowSettingsRoutes from './pages/settings/workflows/routes.js';
import settingsShellRoutes from './pages/settings/shell-routes.js';
import { platformSettingsCategory } from './pages/settings/platform-routes.js';
import invitationSettingsRoutes from './pages/settings/user-invitations/routes.js';
import plugins from './plugins.js';
import {
  defineAppRoutes,
  type AppClientPlugins,
  type AppClientRouteContribution,
  type AppClientRouteDefinition,
} from '@nocobase/app-client/plugins';
import { inventoryKinds, supportsInventoryBatch, type InventoryKind } from '../shared/inventory.js';
import {
  inventoryResource,
  inventoryRoutes,
  overlayTitle,
  supportsExpiry,
  type InventoryOverlay,
} from './pages/inventory/catalog.js';

const inventoryIcons = {
  providers: Building2,
  servers: Server,
  domains: Globe,
  deployments: Network,
  dockers: Container,
};

type PageRoute = Extract<AppClientRouteDefinition, { componentLoader: unknown }>;

const agentPage = { resource: { type: 'page', id: inventoryResource('servers') }, action: 'access' } as const;

function inventoryRoute(kind: InventoryKind): PageRoute {
  const name = inventoryRoutes[kind];
  const title = kind === 'providers' ? 'serviceProviders.title' : `inventory.${kind}.title`;
  const editor = () => import('./pages/inventory/editor.js');
  const operation = () => import('./pages/inventory/operations.js');
  function overlay(route: InventoryOverlay, path: string, componentLoader: PageRoute['componentLoader'], children?: PageRoute[]): PageRoute {
    return {
      name: `${name}-${route}`,
      path,
      presentation: { kind: route === 'detail' ? 'drawer' : 'dialog', title: overlayTitle(kind, route) },
      componentLoader,
      children,
    };
  }
  return {
    name,
    path: `/${name}`,
    auth: 'required',
    authz: { resource: { type: 'page', id: inventoryResource(kind) }, action: 'access' },
    navigation: { title, icon: inventoryIcons[kind] },
    componentLoader: () => import('./pages/inventory/index.js'),
    children: [
      overlay('new', 'new', editor),
      overlay('detail', ':id', () => import('./pages/inventory/detail.js'), [
        overlay('detail-edit', 'edit', editor),
        ...(kind === 'servers' ? [
          overlay('detail-maintenance', 'maintenance', operation),
          ...(['deployments', 'dockers'] as const).map((target): PageRoute => ({
            name: `servers-detail-${target}-new`,
            path: `${target}/new`,
            authz: { resource: { type: 'page', id: inventoryResource(target) }, action: 'access' },
            presentation: { kind: 'dialog', title: overlayTitle(target, 'new') },
            componentLoader: () => editor().then((module) => ({ default: target === 'deployments' ? module.NewServerDeployment : module.NewServerDocker })),
          })),
        ] : []),
      ]),
      overlay('edit', 'edit/:id', editor),
      ...(supportsInventoryBatch(kind) ? [
        overlay('batch', 'batch', () => import('./pages/inventory/batch.js')),
        overlay('batch-remove', 'batch-remove', () => import('./pages/inventory/batch-remove.js')),
      ] : []),
      overlay('import', 'import', () => import('./pages/inventory/workbook-import.js')),
      overlay('remove', 'remove/:id', operation),
      ...(supportsExpiry(kind) ? [overlay('renew', 'renew/:id', operation)] : []),
    ],
  };
}

const appRoutes: AppClientRouteContribution = defineAppRoutes([
  {
    // Every signed-in user reaches the landing page. `authz: 'skip'` takes it out of page authorization entirely, so
    // no permission change can leave a user signed in with nowhere to land.
    authz: 'skip',
    auth: 'required',
    componentLoader: () => import('./pages/home/index.js'),
    name: 'home',
    navigation: { title: 'navigation.home', icon: Home },
    path: '/',
  },
  {
    name: 'inventoryNavigation',
    navigation: { title: 'inventory.title', icon: Layers },
    children: inventoryKinds.map(inventoryRoute),
  },
  {
    name: 'agentNavigation',
    navigation: { title: 'hostAgents.workspace.group', icon: Activity },
    children: [
      {
        name: 'agentOverview', path: '/agents', auth: 'required', authz: agentPage,
        navigation: { title: 'hostAgents.workspace.overview', icon: LayoutDashboard },
        componentLoader: () => import('./pages/host-agents/overview.js'),
        children: [
          {
            name: 'agentChartNew', path: 'charts/new',
            presentation: { kind: 'dialog', title: 'hostAgents.workspace.addChart' },
            componentLoader: () => import('./pages/host-agents/chart-editor.js'),
          },
          {
            name: 'agentChartEdit', path: 'charts/:chartId/edit',
            presentation: { kind: 'dialog', title: 'hostAgents.workspace.editChart' },
            componentLoader: () => import('./pages/host-agents/chart-editor.js'),
          },
        ],
      },
      {
        name: 'agentHealth', path: '/agents/health', auth: 'required', authz: agentPage,
        navigation: { title: 'hostAgents.workspace.health', icon: Activity },
        componentLoader: () => import('./pages/host-agents/health.js'),
      },
      {
        name: 'agentMonitoring', path: '/agents/monitoring', auth: 'required', authz: agentPage,
        navigation: { title: 'hostAgents.workspace.monitoring', icon: ChartLine },
        componentLoader: () => import('./pages/host-agents/monitoring-page.js'),
      },
      {
        name: 'agentChecks', path: '/agents/checks', auth: 'required', authz: agentPage,
        navigation: { title: 'agentChecks.title', icon: Globe },
        componentLoader: () => import('./pages/agent-checks/index.js'),
        children: [
          {
            name: 'agentCheckNew', path: 'new',
            presentation: { kind: 'dialog', title: 'agentChecks.new' },
            componentLoader: () => import('./pages/agent-checks/form.js'),
          },
          {
            name: 'agentCheckEdit', path: ':checkId/edit',
            presentation: { kind: 'dialog', title: 'agentChecks.edit' },
            componentLoader: () => import('./pages/agent-checks/form.js'),
          },
          {
            name: 'agentCheckDetail', path: ':checkId',
            presentation: { kind: 'drawer', title: 'agentChecks.details' },
            componentLoader: () => import('./pages/agent-checks/detail.js'),
          },
        ],
      },
      {
        name: 'agentDocker', path: '/agents/docker', auth: 'required', authz: agentPage,
        navigation: { title: 'agentDocker.title', icon: Container },
        componentLoader: () => import('./pages/agent-docker/index.js'),
      },
      {
        name: 'agentOperations', path: '/agents/operations', auth: 'required', authz: agentPage,
        navigation: { title: 'hostAgents.workspace.operations', icon: ClipboardList },
        componentLoader: () => import('./pages/host-agents/operations.js'),
      },
    ],
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/login.js'),
    breadcrumb: { title: 'auth.signIn' },
    name: 'login',
    path: '/login',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/register.js'),
    breadcrumb: { title: 'auth.registerTitle' },
    name: 'register',
    path: '/register',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/forgot-password.js'),
    breadcrumb: { title: 'auth.forgotTitle' },
    name: 'forgot-password',
    path: '/forgot-password',
  },
  {
    auth: 'guest',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/reset-password.js'),
    breadcrumb: { title: 'auth.resetTitle' },
    name: 'reset-password',
    path: '/reset-password',
  },
  {
    // Where a command line's sign-in sends the person to approve it (`pages/auth/device.tsx`). Optional rather than
    // required so it renders outside the shell, like the sign-in pages; the page sends a guest to sign in and back.
    auth: 'optional',
    authz: 'skip',
    componentLoader: () => import('./pages/auth/device.js'),
    breadcrumb: { title: 'deviceApproval.title' },
    name: 'device',
    path: '/device',
  },
]);

// 系统设置复用统一的分类与权限导航；当前不开放的诊断页面由 runtime 排除。
export function createApplicationRoutes(
  registered: AppClientPlugins = plugins,
): readonly AppClientRouteContribution[] {
  return [
    appRoutes,
    settingsShellRoutes,
    platformSettingsCategory,
    invitationSettingsRoutes,
    personalSettingsRoutes,
    workflowSettingsRoutes,
    inventoryRemindersRoutes,
    hostAgentSettingsRoutes,
    ...(registered.plugins.some(
      ({ packageName }) =>
        packageName === '@nocobase/app-plugin-database-explorer',
    )
      ? [databaseExplorerRoutes]
      : []),
    dataBackupRoutes,
    inventoryReminderDetailRoutes,
  ];
}

const routes: readonly AppClientRouteContribution[] = createApplicationRoutes();

export default routes;
