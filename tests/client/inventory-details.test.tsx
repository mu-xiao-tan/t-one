import { apiClientToken } from '@nocobase/app-client';
import { AuthenticationProvider, authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import { AuthorizationClient, authorizationClientToken } from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import InventoryDetails from '../../client/pages/inventory/detail.js';
import { providerThumbnail } from '../fixtures/provider-logo.js';

const id = 'ab8aacaa-4a5d-4893-8910-bbcae26c590b';
const providerRoute = '/service-providers';
const externalLogo = 'https://cdn.example.test/logo.svg';

async function renderDetail(route: string, kind: 'providers' | 'servers', record: Record<string, unknown>) {
  const resourceId = kind === 'providers' ? 'infraBook.serviceProviders' : 'infraBook.servers';
  const requests: string[] = [];
  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path={`${route}/:id`} element={<InventoryDetails />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: `${route}/${id}`,
      namespace: 't-one',
      namespaces: { 't-one': enUS },
      fetch: answerApi(({ method, path }) => {
        requests.push(path);
        if (method === 'GET' && path === 'authorization/permissions') {
          return { data: { unrestricted: false, permissions: [{ resource: { type: 'composite', id: resourceId }, actions: ['view'] }] } };
        }
        if (method === 'GET' && path === `inventory/${kind}/${id}`) return { data: { id, ...record } };
        return new Response(null, { status: 404 });
      }),
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession: async () => ({ data: null }) });
        app.container.singleton(authorizationClientToken, (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
      },
    },
  );
  return requests;
}

it('shows the uploaded provider logo and all returned template fields without linking the upload', async () => {
  const website = 'https://harbor.example.test';
  const consoleUrl = 'https://console.harbor.example.test';
  await renderDetail(providerRoute, 'providers', {
    name: 'Harbor Hosting', logoUrl: providerThumbnail, website, consoleUrl,
    enabled: false, notes: 'Two-factor authentication required.',
    updatedAt: '2026-01-02T03:04:05.000Z',
  });
  const dialog = within(await screen.findByRole('dialog', { name: 'Harbor Hosting' }));
  const basic = within(dialog.getByRole('region', { name: 'General' }));
  expect(basic.getByRole('img', { name: 'Logo preview' })).toHaveAttribute('src', providerThumbnail);
  expect(basic.queryByText('Uploaded image')).not.toBeInTheDocument();
  expect(basic.getByText('Logo', { selector: 'dt' })).toBeVisible();
  expect(basic.getAllByRole('link').map((link) => link.getAttribute('href'))).toEqual([website, consoleUrl]);
  expect(basic.getByText('Disabled')).toBeVisible();
  expect(basic.getByText('Two-factor authentication required.')).toBeVisible();
  expect(dialog.getByText('Updated', { selector: 'dt' })).toBeVisible();
  expect(dialog.queryByRole('button', { name: 'More actions for Harbor Hosting' })).toBeNull();
});

it('shows a valid external logo and its HTTPS source without sending a referrer', async () => {
  await renderDetail(providerRoute, 'providers', { name: 'External Provider', logoUrl: externalLogo });
  const basic = within(await screen.findByRole('region', { name: 'General' }));
  const image = basic.getByRole('img', { name: 'Logo preview' });
  const source = basic.getByRole('link', { name: externalLogo });
  expect(image).toHaveAttribute('src', externalLogo);
  expect(image).toHaveAttribute('referrerpolicy', 'no-referrer');
  expect(source).toHaveAttribute('href', externalLogo);
  expect(source).toHaveAttribute('rel', 'noreferrer');
});

it('does not turn an unsupported internal logo path into a source link or image request', async () => {
  const internal = '/api/inventory/providers/logo/private';
  await renderDetail(providerRoute, 'providers', { name: 'Harbor Hosting', logoUrl: internal });
  const basic = within(await screen.findByRole('region', { name: 'General' }));
  expect(basic.getByText('Logo', { selector: 'dt' })).toBeVisible();
  expect(basic.getByText('—')).toBeVisible();
  expect(basic.queryByRole('img')).toBeNull();
  expect(basic.queryByRole('link')).toBeNull();
  expect(basic.queryByText(internal)).toBeNull();
});

it('shows only returned fields, retaining named sections for a sparse server record', async () => {
  const requests = await renderDetail('/servers', 'servers', {
    name: 'Restricted Server', managementUrl: null, expiresAt: '2000-01-01',
  });
  const dialog = within(await screen.findByRole('dialog', { name: 'Restricted Server' }));
  expect(dialog.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent)).toEqual(['General', 'Access', 'Renewal']);
  expect(within(dialog.getByRole('region', { name: 'Access' })).getByText('—')).toBeVisible();
  expect(within(dialog.getByRole('region', { name: 'Renewal' })).getByText('Expired')).toBeVisible();
  expect(dialog.queryByText('Price')).toBeNull();
  expect(dialog.queryByText('Related domains')).toBeNull();
  expect(dialog.queryByText('Notes')).toBeNull();
  expect(dialog.queryByText('Updated')).toBeNull();
  expect(requests.filter((path) => path.startsWith('inventory/'))).toEqual([`inventory/servers/${id}`]);
});
