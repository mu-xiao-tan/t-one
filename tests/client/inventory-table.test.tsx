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
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import { inventoryRoutes } from '../../client/pages/inventory/catalog.js';
import InventoryPage from '../../client/pages/inventory/index.js';
import { inventory, type InventoryKind } from '../../shared/inventory.js';
import { inventorySortableField } from '../../shared/inventory-query.js';
import packageMetadata from '../../package.json' with { type: 'json' };

const id = 'fcb9ab60-f62d-49a4-9b4d-c825f0c81497';
const otherId = 'ab8aacaa-4a5d-4893-8910-bbcae26c590b';

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function renderLedger(
  kind: InventoryKind,
  fields: readonly string[],
  fetch: Parameters<typeof answerApi>[0],
  search = '',
) {
  const route = `/${inventoryRoutes[kind]}`;
  return renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path={route} element={<InventoryPage />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route: `${route}${search}`,
      namespace: packageMetadata.name,
      namespaces: { [packageMetadata.name]: enUS },
      fetch: answerApi((request) => {
        if (request.path === 'authorization/permissions') {
          return {
            data: {
              unrestricted: false,
              permissions: [
                {
                  resource: {
                    type: 'composite',
                    id: `infraBook.${kind === 'providers' ? 'serviceProviders' : kind}`,
                  },
                  actions: ['view'],
                },
              ],
            },
          };
        }
        if (request.path === `inventory/${kind}/formFields`) {
          return {
            data: {
              view: fields, create: [], edit: [], batchEdit: [],
              sort: fields.filter((key) => key === 'createdAt' || key === 'updatedAt' || inventory[kind].fields.some((field) => field.key === key && inventorySortableField(field))),
            },
          };
        }
        return fetch(request);
      }),
      services: (app) => {
        app.container.instance(authenticationClientToken, {
          getSession: async () => ({ data: null }),
        });
        app.container.singleton(
          authorizationClientToken,
          (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)),
        );
      },
    },
  );
}

function headings() {
  return screen.getAllByRole('columnheader').map(({ textContent }) => textContent);
}

it('keeps the provider logo by the name and restores the default columns after customizing', async () => {
  const user = userEvent.setup();
  const fields = ['name', 'logoUrl', 'website', 'consoleUrl', 'enabled', 'notes', 'updatedAt'];
  const fetch: Parameters<typeof answerApi>[0] = ({ path }) =>
    path === 'inventory/providers'
      ? {
          data: [{
            id,
            name: 'Harbor Hosting',
            logoUrl: 'https://harbor.example/logo.jpg',
            website: 'https://harbor.example',
            consoleUrl: 'https://console.harbor.example',
            enabled: true,
            notes: 'Account migration complete',
            updatedAt: '2026-11-29T00:00:00.000Z',
            relatedCounts: { servers: 0, domains: 2 },
          }],
          meta: { total: 1 },
        }
      : new Response(null, { status: 404 });
  const defaults = ['Name', 'Website', 'Servers', 'Domains', 'Notes'];
  const first = await renderLedger('providers', fields, fetch);
  expect(await screen.findByRole('link', { name: 'Harbor Hosting' })).toHaveAttribute('href', `/service-providers/${id}`);
  await waitFor(() => expect(headings()).toEqual(defaults));
  expect(screen.getByRole('link', { name: 'Harbor Hosting: 0 servers' })).toHaveTextContent('0');
  expect(screen.getByRole('cell', { name: 'Harbor Hosting' }).querySelector('img')).toHaveAttribute('src', 'https://harbor.example/logo.jpg');
  expect(screen.queryByRole('link', { name: 'https://console.harbor.example' })).not.toBeInTheDocument();
  expect(screen.getByText('Account migration complete')).toBeVisible();

  await user.click(screen.getByRole('button', { name: 'View' }));
  const panel = await screen.findByRole('dialog', { name: 'Toggle columns' });
  expect(within(panel).queryByRole('checkbox', { name: 'Name' })).not.toBeInTheDocument();
  expect(within(panel).queryByRole('checkbox', { name: 'Logo URL' })).not.toBeInTheDocument();
  await user.click(within(panel).getByRole('button', { name: 'Move Servers up' }));
  await user.click(within(panel).getByRole('checkbox', { name: 'Console URL' }));
  await user.click(within(panel).getByRole('checkbox', { name: 'Notes' }));
  await user.click(within(panel).getByRole('checkbox', { name: 'Enabled' }));
  const customized = ['Name', 'Servers', 'Website', 'Domains', 'Console URL', 'Enabled'];
  await user.keyboard('{Escape}');
  expect(headings()).toEqual(customized);
  expect(screen.getByRole('link', { name: 'https://console.harbor.example' })).toHaveAttribute('href', 'https://console.harbor.example');
  first.unmount();

  const second = await renderLedger('providers', fields, fetch);
  await waitFor(() => expect(headings()).toEqual(customized));
  await user.click(screen.getByRole('button', { name: 'View' }));
  await user.click(await screen.findByRole('button', { name: 'Restore default columns' }));
  await user.keyboard('{Escape}');
  expect(headings()).toEqual(defaults);
  expect(localStorage.length).toBe(0);
  second.unmount();

  await renderLedger('providers', ['name', 'website'], fetch);
  await screen.findByRole('link', { name: 'Harbor Hosting: 0 servers' });
  await screen.findByRole('columnheader', { name: 'Website' });
  expect(headings()).toEqual(['Name', 'Website', 'Servers', 'Domains']);
  expect(screen.queryByText('Account migration complete')).not.toBeInTheDocument();
});

it.each([
  ['servers', ['Name', 'Host Agent', 'Public IP addresses', 'Private IP addresses', 'CPU cores', 'Memory (GB)', 'Total disk capacity (GB)', 'Bandwidth (Mbps)', 'Operating system', 'Service provider', 'Expiry date', 'Assignee']],
  ['domains', ['Domain name', 'Registrant', 'Registration date', 'Expiry date', 'Registrar', 'Assignee']],
  ['deployments', ['Subdomain prefix', 'Domain name', 'Server', 'Service description', 'Updated']],
  ['dockers', ['Name', 'Image', 'Server', 'Port mappings', 'Bound deployments']],
] as const)('shows the %s default columns in order', async (kind, expected) => {
  const fields = [...inventory[kind].fields.map(({ key }) => key), 'updatedAt'];
  await renderLedger(kind, fields, ({ path }) => {
    if (path !== `inventory/${kind}`) return new Response(null, { status: 404 });
    return { data: [{ id, [inventory[kind].titleField]: 'Sample record' }], meta: { total: 1 } };
  });
  await screen.findByRole('link', { name: 'Sample record' });
  await waitFor(() => expect(headings()).toEqual(expected));
});

it.each(['servers', 'domains'] as const)('prefixes %s names only when a readable reminder is off', async (kind) => {
  const name = inventory[kind].titleField;
  const data = [
    { id, [name]: 'Reminders off', enabled: true, remind: false },
    { id: otherId, [name]: 'Reminders on', enabled: false, remind: true },
  ];
  const list = () => ({ data, meta: { total: data.length } });
  const visible = await renderLedger(kind, [name, 'enabled', 'remind'], list);
  const off = await screen.findByRole('link', { name: 'Reminders off' });
  const on = screen.getByRole('link', { name: 'Reminders on' });
  const bell = within(off.closest('td')!).getByRole('img', { name: 'Expiry reminders off' });
  expect(bell.nextElementSibling).toBe(off);
  expect(within(on.closest('td')!).queryByRole('img')).not.toBeInTheDocument();
  visible.unmount();

  await renderLedger(kind, [name], list);
  await screen.findByRole('link', { name: 'Reminders off' });
  expect(screen.queryByRole('img', { name: 'Expiry reminders off' })).not.toBeInTheDocument();
});

it('links the provider logo or name to the management address of its own server', async () => {
  await renderLedger('servers', ['name', 'provider', 'managementUrl'], ({ path }) => {
    if (path === 'inventory/servers/choices/provider') {
      return { data: [{ id, label: 'Harbor Hosting', logoUrl: 'https://harbor.example/logo.jpg' }, { id: otherId, label: 'Plain Hosting' }], meta: { total: 2 } };
    }
    if (path !== 'inventory/servers') return new Response(null, { status: 404 });
    return {
      data: [
        { id, name: 'First host', provider: id, managementUrl: 'https://console.example/first' },
        { id: otherId, name: 'Second host', provider: otherId, managementUrl: 'https://console.example/second' },
        { id: 'third', name: 'Third host', provider: id },
      ],
      meta: { total: 3 },
    };
  });
  const first = await screen.findByRole('row', { name: /First host/ });
  const linkedLogo = await within(first).findByRole('link', { name: 'Harbor Hosting' });
  expect(linkedLogo).toHaveAttribute('href', 'https://console.example/first');
  const logo = within(linkedLogo).getByRole('img', { name: 'Harbor Hosting' });
  expect(logo).toHaveAttribute('src', 'https://harbor.example/logo.jpg');
  fireEvent.error(logo);
  expect(linkedLogo).toHaveTextContent('Harbor Hosting');
  const second = screen.getByRole('row', { name: /Second host/ });
  expect(within(second).getByRole('link', { name: 'Plain Hosting' })).toHaveAttribute('href', 'https://console.example/second');
  const third = screen.getByRole('row', { name: /Third host/ });
  expect(within(third).getByRole('img', { name: 'Harbor Hosting' })).toBeVisible();
  expect(within(third).queryByRole('link', { name: 'Harbor Hosting' })).not.toBeInTheDocument();
});

it('shows the registrar logo and the DNS provider name when the latter has no logo', async () => {
  await renderLedger('domains', ['domain', 'registrar', 'dnsProvider'], ({ path }) => {
    if (path.endsWith('/choices/registrar')) return { data: [{ id, label: 'Registrar One', logoUrl: 'https://registrar.example/logo.jpg' }], meta: { total: 1 } };
    if (path.endsWith('/choices/dnsProvider')) return { data: [{ id: otherId, label: 'DNS Only' }], meta: { total: 1 } };
    if (path !== 'inventory/domains') return new Response(null, { status: 404 });
    return { data: [{ id, domain: 'example.test', registrar: id, dnsProvider: otherId }], meta: { total: 1 } };
  });
  const logo = await screen.findByRole('img', { name: 'Registrar One' });
  expect(logo).toHaveAttribute('src', 'https://registrar.example/logo.jpg');
  expect(logo.closest('a')).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'View' }));
  await user.click(await screen.findByRole('checkbox', { name: 'DNS provider' }));
  await user.keyboard('{Escape}');
  expect(screen.getByRole('cell', { name: 'DNS Only' })).toBeVisible();
});

it('batches unique relation IDs and renders only the choices returned under View', async () => {
  const domains = Array.from({ length: 101 }, (_, index) =>
    `abcdefab-abcd-4abc-8abc-${String(index).padStart(12, '0')}`,
  );
  const batches: string[][] = [];
  const requested: string[] = [];
  const fetch: Parameters<typeof answerApi>[0] = ({ path, query }) => {
    requested.push(path);
    if (path === 'inventory/servers') {
      return {
        data: [
          { id, name: 'First host', domains: domains.slice(0, 100), assignee: 'private-user' },
          { id: otherId, name: 'Second host', domains: [domains[0], domains[100]] },
        ],
        meta: { total: 2 },
      };
    }
    if (path === 'inventory/servers/choices/domains') {
      const ids = String(query?.ids).split(',');
      batches.push(ids);
      return {
        data: [
          ...(ids.includes(domains[0]!) ? [{ id: domains[0], label: 'Shared domain' }] : []),
          ...(ids.includes(domains[100]!) ? [{ id: domains[100], label: 'Last domain' }] : []),
        ],
        meta: { total: 1 },
      };
    }
    throw new Error(`Unexpected endpoint: ${path}`);
  };
  await renderLedger('servers', ['name', 'domains'], fetch);
  await userEvent.click(await screen.findByRole('button', { name: 'View' }));
  await userEvent.click(await screen.findByRole('checkbox', { name: 'Related domains' }));
  await userEvent.keyboard('{Escape}');
  expect(await screen.findByRole('cell', { name: 'Shared domain, Last domain' })).toBeVisible();
  expect(screen.getByRole('cell', { name: 'Shared domain', exact: true })).toBeVisible();
  expect(batches.map((batch) => batch.length).sort()).toEqual([1, 100]);
  expect(batches.flat().sort()).toEqual(domains);
  expect(screen.queryByRole('columnheader', { name: 'Assignee' })).not.toBeInTheDocument();
  expect(requested).not.toContain('inventory/servers/choices/assignee');
  expect(screen.queryByText(domains[1]!)).not.toBeInTheDocument();
});

it('preserves other filters for quick counts and returns to the server default after clearing an explicit sort', async () => {
  const user = userEvent.setup();
  const listQueries: URLSearchParams[] = [];
  const countQueries: URLSearchParams[] = [];
  await renderLedger('servers', ['name', 'region', 'expiresAt', 'remind', 'createdAt', 'updatedAt'], ({ path, query }) => {
    if (path === 'inventory/servers/expiryCounts') {
      countQueries.push(new URLSearchParams(query as Record<string, string>));
      return { data: { total: 1, expired: 1, today: 0, upcoming: 0, missing: 0, reminders: 1 } };
    }
    if (path === 'inventory/servers') {
      listQueries.push(new URLSearchParams(query as Record<string, string>));
      return {
        data: [{ id, name: 'Harbor host', region: 'East', expiresAt: '2000-01-01' }],
        meta: { total: 1 },
      };
    }
    return new Response(null, { status: 404 });
  }, '?q=harbor&region=East');

  const quickFilters = await screen.findByRole('region', { name: 'Expiry quick filters' });
  const toolbar = screen.getByRole('searchbox', { name: 'Search servers' }).closest('[data-slot="data-table-toolbar"]');
  const view = screen.getByRole('button', { name: 'View' });
  expect(toolbar?.lastElementChild).toContainElement(view);
  expect(quickFilters.nextElementSibling).toBe(view);
  await user.click(await within(quickFilters).findByRole('button', { name: 'Expired 1' }));
  await waitFor(() => expect(listQueries.at(-1)?.get('expiry')).toBe('expired'));
  expect(listQueries.at(-1)?.get('region')).toBe('East');
  expect(listQueries.at(-1)?.get('q')).toBe('harbor');
  expect(countQueries.map((query) => query.toString())).toEqual(['q=harbor&region=East']);
  expect(within(quickFilters).getByRole('button', { name: 'Expired 1' })).toHaveAttribute('aria-pressed', 'true');
  await user.click(within(quickFilters).getByRole('button', { name: 'Reminders on 1' }));
  await waitFor(() => expect(listQueries.at(-1)?.get('expiry')).toBe('reminders'));
  await user.click(within(quickFilters).getByRole('button', { name: 'No expiry date 0' }));
  await waitFor(() => expect(listQueries.at(-1)?.get('expiry')).toBe('missing'));
  expect(countQueries.map((query) => query.toString())).toEqual(['q=harbor&region=East']);

  await user.click(view);
  await user.click(await screen.findByRole('checkbox', { name: 'Updated' }));
  await user.keyboard('{Escape}');
  expect(screen.getByRole('columnheader', { name: 'Updated' })).toHaveAttribute('aria-sort', 'none');
  for (const [sort, order] of [['ascending', 'asc'], ['descending', 'desc'], ['none', null]] as const) {
    const currentHeader = screen.getByRole('columnheader', { name: 'Updated' });
    await user.click(within(currentHeader).getByRole('button', { name: 'Updated' }));
    await waitFor(() => expect(listQueries.at(-1)?.get('order')).toBe(order));
    expect(listQueries.at(-1)?.get('sort')).toBe(order ? 'updatedAt' : null);
    expect(listQueries.at(-1)?.get('expiry')).toBe('missing');
    expect(screen.getByRole('columnheader', { name: 'Updated' })).toHaveAttribute('aria-sort', sort);
    // Each click is against the current, settled table rather than a header during its query transition.
    await screen.findByRole('link', { name: 'Harbor host' });
  }
});

it('edits a nested condition group and keeps it in list and counts until reset', async () => {
  const user = userEvent.setup();
  const lists: URLSearchParams[] = [];
  const counts: URLSearchParams[] = [];
  await renderLedger('servers', ['name', 'expiresAt'], ({ path, query }) => {
    if (path === 'inventory/servers') {
      lists.push(new URLSearchParams(query as Record<string, string>));
      return { data: [{ id, name: 'Harbor host' }], meta: { total: 1 } };
    }
    if (path === 'inventory/servers/expiryCounts') {
      counts.push(new URLSearchParams(query as Record<string, string>));
      return { data: { total: 1, expired: 0, today: 0, upcoming: 0, missing: 1 } };
    }
    return new Response(null, { status: 404 });
  });
  await user.click(await screen.findByRole('button', { name: 'Filters' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Filters' }));
  const basic = dialog.getByRole('tab', { name: 'Basic search' });
  const advanced = dialog.getByRole('tab', { name: 'Advanced filters' });
  expect(basic).toHaveAttribute('aria-selected', 'true');
  expect(dialog.queryByRole('button', { name: 'Add group' })).not.toBeInTheDocument();
  await user.type(dialog.getByRole('textbox', { name: 'Name' }), 'host');
  await user.click(advanced);
  await user.click(dialog.getByRole('button', { name: 'Add group' }));
  const nested = within(dialog.getAllByRole('group', { name: 'Condition group' })[1]);
  await user.click(nested.getByRole('combobox', { name: 'Match mode' }));
  await user.click(await screen.findByRole('option', { name: 'Match any (OR)' }));
  await user.click(nested.getByRole('button', { name: 'Add condition' }));
  await user.click(basic);
  expect(dialog.getByRole('textbox', { name: 'Name' })).toHaveValue('host');
  await user.click(dialog.getByRole('button', { name: 'Apply filters' }));
  expect(dialog.getByRole('alert')).toHaveTextContent('Complete or remove incomplete groups and conditions.');
  expect(advanced).toHaveAttribute('aria-selected', 'true');
  await user.type(dialog.getByRole('textbox', { name: 'Value' }), 'Harbor');
  await user.click(basic);
  await user.click(dialog.getByRole('button', { name: 'Apply filters' }));
  const encoded = JSON.stringify({ op: 'and', conditions: [{ op: 'or', conditions: [{ field: 'name', op: 'contains', value: 'Harbor' }] }] });
  await waitFor(() => expect(lists.at(-1)?.get('conditions')).toBe(encoded));
  await waitFor(() => expect(counts.at(-1)?.get('conditions')).toBe(encoded));
  expect(lists.at(-1)?.get('title')).toBe('host');
  expect(screen.queryByRole('button', { name: /Reminders on/u })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: /^Filters/u }));
  const reopened = within(await screen.findByRole('dialog', { name: 'Filters' }));
  expect(reopened.getByRole('tab', { name: 'Basic search' })).toHaveAttribute('aria-selected', 'true');
  expect(reopened.getByRole('textbox', { name: 'Name' })).toHaveValue('host');
  await user.click(reopened.getByRole('tab', { name: 'Advanced filters' }));
  expect(reopened.getByRole('textbox', { name: 'Value' })).toHaveValue('Harbor');
  await user.click(reopened.getByRole('button', { name: 'Reset' }));
  await user.click(reopened.getByRole('button', { name: 'Apply filters' }));
  await waitFor(() => expect(lists.at(-1)?.has('conditions')).toBe(false));
  await waitFor(() => expect(counts.at(-1)?.has('conditions')).toBe(false));
  expect(lists.at(-1)?.has('title')).toBe(false);
});

it('keeps phone cards compact and their expiry badge numeric', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(max-width: 767px)',
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  await renderLedger('servers', ['name', 'account', 'region', 'expiresAt', 'enabled', 'remind'], ({ path }) => {
    if (path === 'inventory/servers/expiryCounts') {
      return { data: { total: 1, expired: 1, today: 0, upcoming: 0 } };
    }
    return {
      data: [{ id, name: 'Harbor host', account: 'Provider account', region: 'East', expiresAt: '2000-01-01', enabled: false, remind: false }],
      meta: { total: 1 },
    };
  });
  const link = await screen.findByRole('link', { name: 'Harbor host' });
  const card = link.closest('li')!;
  expect(within(card).getByText('East')).toBeVisible();
  expect(within(card).getByRole('img', { name: 'Expiry reminders off' }).nextElementSibling).toBe(link);
  expect(card.querySelector('[data-inventory-expiry="expired"] [aria-hidden="true"]')?.textContent).toMatch(/^[-−][\d,]+$/u);
  expect(within(card).queryByText('Expired')).not.toBeInTheDocument();
  expect(within(card).queryByText('Enabled')).not.toBeInTheDocument();
  expect(within(card).queryByText('Disabled')).not.toBeInTheDocument();
  expect(screen.queryByText('Provider account')).not.toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'View' })).not.toBeInTheDocument();
});
