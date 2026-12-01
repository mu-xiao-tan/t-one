import type { AppClientRegisteredRoute } from '@nocobase/app-client/plugins';
import type { ReactElement } from 'react';
import { Outlet } from 'react-router';

import { RouteTreeProvider, type RouteAccess } from './route-context.js';
import { RouteDocumentTitle } from './route-document-title.js';

export function StandalonePageLayout({
  routes,
  access,
}: {
  readonly routes: readonly AppClientRegisteredRoute[];
  readonly access?: RouteAccess;
}): ReactElement {
  return (
    <RouteTreeProvider routes={routes} access={access}>
      <RouteDocumentTitle />
      <div className='relative min-h-svh'>
        <Outlet />
      </div>
    </RouteTreeProvider>
  );
}
