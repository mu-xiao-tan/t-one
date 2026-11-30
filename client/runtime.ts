import defaultConfigs from './config/index.js';
import { createAppClientConfig } from '@nocobase/app-client';
import { defineClientPlugins } from '@nocobase/app-client/plugins';
import { defineAppRuntime } from '@nocobase/app-client/runtime';

import { headerActionOverrides, headerActions } from './header-actions.js';
import locales from './locales/index.js';
import plugins from './plugins.js';
import { placePlatformSettings } from './pages/settings/platform-routes.js';
import reactProviders from './react-providers.js';
import { createApplicationRoutes } from './routes.js';
import serviceProviders from './service-provider.js';

// 保持插件注册源可由 CLI 管理，设置分层只调整贡献给宿主的路由。
const settingsPlugins = defineClientPlugins(
  plugins.plugins.map(placePlatformSettings),
);

const appRuntime = defineAppRuntime({
  packageName: 't-one',
  createAppConfig: createAppClientConfig,
  defaultConfigs,
  serviceProviders,
  locales,
  reactProviders,
  routes: () => createApplicationRoutes(settingsPlugins),
  plugins: settingsPlugins,
  // 诊断服务保留，但不在当前后台开放页面。
  excludedRouteIds: [
    't-one:databaseExplorer',
    '@nocobase/app-plugin-foundation:plugins',
    '@nocobase/app-plugin-foundation:legacyFoundation',
    '@nocobase/app-plugin-foundation:legacyCapabilities',
    '@nocobase/app-plugin-foundation:legacyCapabilityDetail',
  ],
  headerActions,
  headerActionOverrides,
});

export default appRuntime;
