import { apiClientToken } from '@nocobase/app-client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitForElementToBeRemoved, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';

import packageMetadata from '../../package.json' with { type: 'json' };
import enUS from '../../client/locales/en-US.js';
import HomePage from '../../client/pages/home/index.js';
import HomeRenewalDetail from '../../client/pages/home/renewal-detail.js';

function renderHome() {
  return renderWithApp(<HomePage />, {
    namespace: packageMetadata.name,
    namespaces: { [packageMetadata.name]: enUS },
    fetch: answerApi(() => ({
      data: { unrestricted: false, permissions: [] },
    })),
    services: (app) => {
      app.container.singleton(
        authorizationClientToken,
        (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
      );
    },
  });
}

it('introduces the shared inventory without offering template demos', async () => {
  await renderHome();

  expect(
    screen.getByRole('heading', { level: 1, name: 'T-One Dashboard' }),
  ).toBeVisible();
  expect(
    screen.getByText(
      'See your servers in one place. Stay ahead of maintenance.',
    ),
  ).toBeVisible();
  expect(screen.queryByText('Built-in capabilities')).not.toBeInTheDocument();
  expect(
    screen.queryByRole('button', { name: /view prompts/i }),
  ).not.toBeInTheDocument();
});

it('keeps the introduction hidden when returning home until it is shown again', async () => {
  const user = userEvent.setup();
  const first = await renderHome();
  const hide = screen.getByRole('button', {
    name: 'Hide dashboard introduction',
  });
  hide.focus();
  await user.keyboard('{Enter}');
  expect(
    screen.getByRole('button', { name: 'Show dashboard introduction' }),
  ).toHaveFocus();
  expect(
    screen.queryByText(
      'See your servers in one place. Stay ahead of maintenance.',
    ),
  ).not.toBeInTheDocument();
  first.unmount();

  const second = await renderHome();
  expect(
    screen.queryByText(
      'See your servers in one place. Stay ahead of maintenance.',
    ),
  ).not.toBeInTheDocument();
  await user.click(
    screen.getByRole('button', { name: 'Show dashboard introduction' }),
  );
  second.unmount();

  await renderHome();
  expect(
    screen.getByText(
      'See your servers in one place. Stay ahead of maintenance.',
    ),
  ).toBeVisible();
});

const server = { id: 'server-1', name: 'North host', expiresAt: '2026-01-02' };
const domain = { id: 'domain-1', domain: 'north.example', expiresAt: '2026-01-03' };

function renderRenewals({ domainView = true, failDomain = false } = {}) {
  const requests: string[] = [];
  const rendered = renderWithApp(
    <Routes>
      <Route path='/' element={<HomePage />}>
        <Route path='renewals/:kind/:id' element={<HomeRenewalDetail />} />
      </Route>
    </Routes>,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(({ path, query }) => {
        requests.push(path);
        if (path === 'authorization/permissions') return {
          data: { unrestricted: false, permissions: [
            { resource: { type: 'page', id: 'infraBook.servers' }, actions: ['access'] },
            { resource: { type: 'composite', id: 'infraBook.servers' }, actions: ['view', 'edit'] },
            { resource: { type: 'page', id: 'infraBook.domains' }, actions: ['access'] },
            ...(domainView ? [{ resource: { type: 'composite', id: 'infraBook.domains' }, actions: ['view'] }] : []),
          ] },
        };
        if (path === `inventory/servers/${server.id}`) {
          return { data: { ...server, allowedActions: { edit: true } } };
        }
        const expiry = query?.expiry;
        if (path === 'inventory/servers' && expiry) return expiry === 'expired'
          ? { data: [server], meta: { total: 8 } } : { data: [], meta: { total: 0 } };
        if (path === 'inventory/domains' && expiry) return expiry === 'expired'
          ? failDomain ? new Response(null, { status: 500 }) : { data: [domain], meta: { total: 12 } }
          : { data: [], meta: { total: 0 } };
        return new Response(null, { status: 404 });
      }),
      services: (app) => {
        app.container.singleton(authorizationClientToken, (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
      },
    },
  );
  return { rendered, requests };
}

it('compares authorized expiry counts, and closes a renewal without leaving home', async () => {
  const user = userEvent.setup();
  await renderRenewals().rendered;
  const table = within(await screen.findByRole('table', { name: 'Renewal overview' }));
  expect(await table.findByRole('cell', { name: '20' })).toBeVisible();
  expect(table.getByRole('link', { name: 'Servers · Overdue: 8' })).toHaveAttribute('href', '/servers?expiry=expired');
  const today = table.getByRole('row', { name: /Due today/ });
  expect(within(today).queryByRole('link')).not.toBeInTheDocument();
  expect(within(today).queryByText('0')).not.toBeInTheDocument();

  const record = screen.getByRole('link', { name: 'North host' });
  await user.click(record);
  const detail = await screen.findByRole('dialog', { name: 'North host' });
  const drawer = within(detail);
  expect(drawer.getByRole('button', { name: 'Open in inventory' })).toHaveAttribute('href', '/servers/server-1');
  expect(drawer.queryByRole('button', { name: /more actions/i })).not.toBeInTheDocument();
  const closed = waitForElementToBeRemoved(detail);
  await user.click(drawer.getByRole('button', { name: 'Cancel' }));
  await closed;
  expect(screen.getByRole('heading', { name: 'T-One Dashboard' })).toBeVisible();
  expect(record).toHaveFocus();
});

it('does not request domain data when the account only has permission to open its page', async () => {
  const { rendered, requests } = renderRenewals({ domainView: false });
  await rendered;
  expect(await screen.findByRole('link', { name: 'North host' })).toBeVisible();
  const table = within(screen.getByRole('table', { name: 'Renewal overview' }));
  expect(table.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Due status', 'Servers']);
  expect(requests.some((path) => path.startsWith('inventory/domains'))).toBe(false);
});

it('does not present a partial count as the combined total when one resource fails to load', async () => {
  await renderRenewals({ failDomain: true }).rendered;
  expect(await screen.findByRole('alert')).toHaveTextContent('Some renewal figures could not be loaded.');
  const row = screen.getByRole('row', { name: /Overdue/ });
  expect(await within(row).findByRole('link', { name: 'Servers · Overdue: 8' })).toBeVisible();
  expect(within(row).getAllByRole('cell', { name: '…' })).toHaveLength(2);
});
