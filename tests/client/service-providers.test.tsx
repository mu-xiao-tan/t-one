import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import ServiceProvidersPage from '../../client/pages/inventory/index.js';
import enUS from '../../client/locales/en-US.js';
import packageMetadata from '../../package.json' with { type: 'json' };

it('recovers from a failed list request without losing the search or granting writes', async () => {
  const search = '?q=harbor';
  let available = false;
  const fetch = answerApi(({ method, path, query }) => {
    if (method !== 'GET') return new Response(null, { status: 405 });
    if (path === 'authorization/permissions')
      return {
        data: {
          unrestricted: false,
          permissions: [
            {
              resource: { type: 'composite', id: 'infraBook.serviceProviders' },
              actions: ['view'],
            },
          ],
        },
      };
    if (path !== 'inventory/providers') return new Response(null, { status: 404 });
    if (!available)
      return Response.json(
        { error: { message: 'Unavailable' } },
        { status: 500 },
      );
    if (query?.q !== 'harbor') return { data: [], meta: { total: 0 } };
    return {
      data: [
        {
          id: 'fcb9ab60-f62d-49a4-9b4d-c825f0c81497',
          name: 'Harbor Hosting',
          website: null,
          notes: null,
          updatedAt: '2026-11-29T00:00:00.000Z',
        },
      ],
      meta: { total: 1 },
    };
  });

  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/service-providers' element={<ServiceProvidersPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: `/service-providers${search}`,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch,
      services: (app) => {
        app.container.instance(authenticationClientToken, {
          getSession: async () => ({ data: null }),
        });
        app.container.singleton(
          authorizationClientToken,
          (resolver) =>
            new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
  expect(await screen.findByText('Unable to load list')).toBeVisible();
  available = true;
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
  expect(
    await screen.findByRole('link', { name: 'Harbor Hosting' }),
  ).toHaveAttribute('href', expect.stringContaining(search));
  expect(screen.queryByText('New provider')).not.toBeInTheDocument();
});
