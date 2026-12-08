import { apiClientToken } from '@nocobase/app-client';
import {
  AuthenticationProvider,
  authenticationClientToken,
} from '@nocobase/app-plugin-authentication/client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import {
  answerApi,
  renderWithApp,
  type ApiCall,
} from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';

import packageMetadata from '../../package.json' with { type: 'json' };
import enUS from '../../client/locales/en-US.js';
import HomePage from '../../client/pages/home/index.js';

function renderHome(
  api: (call: ApiCall) => unknown = () => ({
    data: { unrestricted: false, permissions: [] },
  }),
) {
  return renderWithApp(
    <AuthenticationProvider>
      <HomePage />
    </AuthenticationProvider>,
    {
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi(api),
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

it('shows a compact trend for the selected check and opens the same Agent in details', async () => {
  const user = userEvent.setup();
  const at = Date.parse('2026-12-01T12:00:00Z');
  const api = vi.fn(({ path }: ApiCall) => {
    if (path === 'authorization/permissions')
      return {
        data: {
          unrestricted: false,
          permissions: [
            {
              resource: { type: 'page', id: 'infraBook.servers' },
              actions: ['access'],
            },
            {
              resource: { type: 'composite', id: 'infraBook.servers' },
              actions: ['view'],
            },
          ],
        },
      };
    if (path === 'hostAgents/boundServers') return { data: [] };
    if (path === 'agentChecks')
      return {
        data: [
          {
            id: 'status',
            label: 'Status service',
            status: 'partial',
            recipients: [
              { id: 'alpha', name: 'Alpha', status: 'up', latest: null },
              { id: 'beta', name: 'Beta', status: 'down', latest: null },
            ],
          },
        ],
        meta: { page: 1, pageSize: 20, total: 1 },
      };
    if (
      path === 'agentChecks/status/agents/alpha/trend' ||
      path === 'agentChecks/status/agents/beta/trend'
    )
      return {
        data: {
          windowStart: at - 60_000,
          windowEnd: at + 60_000,
          points: [
            {
              at,
              bucketSeconds: 60,
              success: path.includes('/alpha/') ? 4 : 1,
              failure: path.includes('/alpha/') ? 0 : 3,
              unknown: 0,
              duration: { avg: 40, min: 20, max: 80 },
            },
          ],
        },
      };
    if (path === 'inventory/servers') return { data: [], meta: { total: 0 } };
    return new Response(null, { status: 404 });
  });
  await renderHome(api);
  const monitoring = within(
    await screen.findByRole('region', { name: 'Monitoring at a glance' }),
  );
  await user.click(monitoring.getByRole('tab', { name: 'Checks' }));
  await user.click(await monitoring.findByRole('combobox', { name: 'Agent' }));
  await user.click(await screen.findByRole('option', { name: 'Beta' }));
  const trend = await monitoring.findByRole('img', {
    name: 'Check status proportions',
  });
  expect(within(trend.closest('figure')!).getByText('75%')).toBeVisible();
  expect(
    monitoring.queryByRole('img', { name: 'Response duration' }),
  ).not.toBeInTheDocument();
  expect(
    monitoring.getByRole('link', { name: 'Open check details' }),
  ).toHaveAttribute('href', '/agents/checks/status?page=1&agent=beta');
});

it('does not show or request monitoring without server page access', async () => {
  const api = vi.fn(({ path }: ApiCall) =>
    path === 'authorization/permissions'
      ? {
          data: {
            unrestricted: false,
            permissions: [
              {
                resource: { type: 'composite', id: 'infraBook.servers' },
                actions: ['view'],
              },
            ],
          },
        }
      : new Response(null, { status: 404 }),
  );
  await renderHome(api);
  expect(
    screen.queryByRole('region', { name: 'Monitoring at a glance' }),
  ).not.toBeInTheDocument();
  expect(api).not.toHaveBeenCalledWith(
    expect.objectContaining({ path: 'hostAgents/boundServers' }),
  );
});
