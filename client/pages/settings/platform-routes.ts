import {
  defineSystemSettingsRoutes,
  type AppClientPluginRegistration,
  type AppClientRouteDefinition,
} from '@nocobase/app-client/plugins';
import { isPlatformSettingsResource } from '../../../shared/settings-tiers.js';

export const PLATFORM_SETTINGS_CATEGORY = 'platform';

export const platformSettingsCategory = defineSystemSettingsRoutes([
  {
    name: PLATFORM_SETTINGS_CATEGORY,
    category: true,
    navigation: { title: 'settings.platform', order: 1000 },
    children: [],
  },
]);

// 在路由注册前调整宿主权限与分类，保留插件的路由 ID、地址、编辑器和翻译。
export function placePlatformSettings(
  plugin: AppClientPluginRegistration,
): AppClientPluginRegistration {
  return {
    ...plugin,
    routes: plugin.routes.map((contribution) =>
      contribution.parent === 'systemSettings'
        ? {
            ...contribution,
            routes: contribution.routes.map(placePlatformRoute),
          }
        : contribution,
    ),
  };
}

function placePlatformRoute(
  route: AppClientRouteDefinition,
): AppClientRouteDefinition {
  if (
    route.componentLoader &&
    typeof route.authz === 'object' &&
    isPlatformSettingsResource(route.authz.resource)
  ) {
    return requireRoot({ ...route, parent: PLATFORM_SETTINGS_CATEGORY });
  }
  return route;
}

function requireRoot(
  route: AppClientRouteDefinition,
): AppClientRouteDefinition {
  if (route.componentLoader) {
    return {
      ...route,
      authz: 'unrestricted' as const,
      children: route.children?.map(requireRoot),
    };
  }
  return { ...route, children: route.children.map(requireRoot) };
}
