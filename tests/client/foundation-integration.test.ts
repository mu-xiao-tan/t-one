import { resolveAppRuntime } from '@nocobase/app-client/runtime';
import { describe, expect, it } from 'vitest';

import appRuntime from '../../client/runtime.js';
import { permissionPageCatalog } from '../../client/pages/settings/permission-catalog.js';
import cliPlugins from '../../cli/plugins.js';
import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';

function flatten(
  routes: readonly AppClientRegisteredRoute[],
): AppClientRegisteredRoute[] {
  return routes.flatMap((route) => [route, ...flatten(route.children ?? [])]);
}

describe('plugins page integration', () => {
  it('keeps diagnostics and their legacy addresses out of the T-One client', async () => {
    const { routes } = await resolveAppRuntime(appRuntime);
    const registered = flatten(routes);
    expect(
      registered.filter(
        ({ packageName }) => packageName === '@nocobase/app-plugin-foundation',
      ),
    ).toEqual([]);
    const paths = registered.map(({ path }) => path);
    for (const path of [
      '/settings/plugins',
      '/settings/foundation',
      '/settings/capabilities',
      '/settings/capabilities/:entryId',
      '/settings/database-explorer',
    ]) {
      expect(paths).not.toContain(path);
    }

    expect(
      registered
        .filter(({ path }) =>
          ['/settings/authentication', '/settings/notifications'].includes(path),
        )
        .map(({ path, authz }) => [path, authz])
        .sort(),
    ).toEqual([
      ['/settings/authentication', 'unrestricted'],
      ['/settings/notifications', 'unrestricted'],
    ]);
  });

  it('excludes platform settings from the role editor without losing application modules', async () => {
    const { routes } = await resolveAppRuntime(appRuntime);
    const settingsPaths = permissionPageCatalog(routes).settings.flatMap(
      ({ modules }) => modules.map(({ target }) => target.path),
    );
    for (const path of [
      '/settings/authentication',
      '/settings/database-explorer',
      '/settings/notifications',
      '/settings/plugins',
      '/settings/workflows/definitions',
      '/settings/automation/schedules',
    ]) {
      expect(settingsPaths).not.toContain(path);
    }
    expect(settingsPaths).toEqual(
      expect.arrayContaining([
        '/settings/users',
        '/settings/roles',
        '/settings/inventory-reminders',
      ]),
    );
  });

  it('adds no build step: the plugin contributes no commands', () => {
    expect(
      cliPlugins.plugins.map((plugin) => plugin.packageName),
    ).not.toContain('@nocobase/app-plugin-foundation');
  });
});
