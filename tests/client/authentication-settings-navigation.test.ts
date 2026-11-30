import { resolveAppRuntime } from '@nocobase/app-client/runtime';
import { describe, expect, it } from 'vitest';

import appRuntime from '../../client/runtime.js';
import {
  buildPersonalSettingsNavigation,
  buildSettingsCatalog,
  firstNavigationPage,
} from '../../client/routing/route-navigation.js';

describe('the authentication plugin’s settings pages in the application', () => {
  it('keeps global Authentication out of the menu and gates its direct routes on ROOT', async () => {
    const { routes } = await resolveAppRuntime(appRuntime);
    expect(
      buildSettingsCatalog(routes, new Set()).flatMap(({ modules }) =>
        modules.map(({ target }) => target.path),
      ),
    ).not.toContain('/settings/authentication');
    const flatten = (entries: typeof routes): typeof routes =>
      entries.flatMap((route) => [route, ...flatten(route.children ?? [])]);
    const page = flatten(routes).find(
      ({ path }) => path === '/settings/authentication',
    );
    expect(page).toMatchObject({
      id: '@nocobase/app-plugin-authentication:authenticationSettings',
      auth: 'required',
      authz: 'unrestricted',
    });
    const paths = ['/sso', '/two-factor', '/passkey'].map(
      (suffix) => `/settings/authentication${suffix}`,
    );
    expect(
      flatten(routes)
        .filter(({ path }) => paths.includes(path))
        .map(({ authz, path }) => ({ authz, path })),
    ).toEqual(paths.map((path) => ({ authz: 'unrestricted', path })));
  });

  it('retains the personal security page without a platform grant', async () => {
    const { routes } = await resolveAppRuntime(appRuntime);
    const menu = buildPersonalSettingsNavigation(routes, new Set());
    const account = menu.find(
      ({ route }) => route.name === 'personalSettings.account',
    );
    expect(firstNavigationPage(menu)?.path).toBe('/me/profile');
    expect(account?.children.map(({ route }) => [route.path, route.authz]))
      .toContainEqual(['/me/security', 'skip']);
  });
});
