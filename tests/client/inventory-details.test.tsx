import { apiClientToken } from '@nocobase/app-client';
import { AuthenticationProvider, authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import { AuthorizationClient, authorizationClientToken } from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import InventoryDetails from '../../client/pages/inventory/detail.js';
import type { HostAgent } from '../../client/pages/host-agents/model.js';
import { NewServerDeployment } from '../../client/pages/inventory/editor.js';
import InventoryOperation from '../../client/pages/inventory/operations.js';
import { InventoryFieldsProvider } from '../../client/pages/inventory/permissions.js';
import { providerThumbnail } from '../fixtures/provider-logo.js';

const id = 'ab8aacaa-4a5d-4893-8910-bbcae26c590b';
const providerRoute = '/service-providers';
const externalLogo = 'https://cdn.example.test/logo.svg';

interface DetailFixture {
  readonly child?: string;
  readonly search?: string;
  readonly permissions?: readonly { resource: { type: 'page' | 'composite' | 'settings'; id: string }; actions: readonly string[] }[];
  readonly data?: Readonly<Record<string, unknown>>;
}

async function renderDetail(route: string, kind: 'providers' | 'servers', record: Record<string, unknown>, fixture: DetailFixture = {}) {
  const resourceId = kind === 'providers' ? 'infraBook.serviceProviders' : 'infraBook.servers';
  const requests: string[] = [];
  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path={`${route}/:id`} element={<InventoryFieldsProvider kind={kind}><InventoryDetails /></InventoryFieldsProvider>}>
          {kind === 'servers' ? <>
            <Route path='maintenance' element={<InventoryOperation />} />
            <Route path='deployments/new' element={<NewServerDeployment />} />
          </> : null}
        </Route>
      </Routes>
    </AuthenticationProvider>,
    {
      route: `${route}/${id}${fixture.child ?? ''}${fixture.search ?? ''}`,
      namespace: 't-one',
      namespaces: { 't-one': enUS },
      fetch: answerApi(({ method, path }) => {
        requests.push(path);
        if (method === 'GET' && path === 'authorization/permissions') {
          return { data: { unrestricted: false, permissions: [
            { resource: { type: 'composite', id: resourceId }, actions: ['view'] },
            ...(fixture.permissions ?? []),
          ] } };
        }
        if (method === 'GET' && path === `inventory/${kind}/${id}`) return { data: { id, ...record } };
        if (method === 'GET' && path === `inventory/${kind}/formFields`) return { data: { view: [], create: [], edit: ['notes'], batchEdit: [], sort: [] } };
        if (method === 'GET' && path === 'inventory/deployments/formFields') return { data: { view: [], create: ['subdomain', 'domain', 'server'], edit: [], batchEdit: [], sort: [] } };
        if (method === 'GET' && fixture.data && Object.hasOwn(fixture.data, path)) return fixture.data[path];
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

it('shows only returned field groups and shows their fields only on the selected server tab', async () => {
  const user = userEvent.setup();
  const requests = await renderDetail('/servers', 'servers', {
    name: 'Restricted Server', managementUrl: null, expiresAt: '2000-01-01',
  }, { permissions: [{ resource: { type: 'composite', id: 'infraBook.deployments' }, actions: ['view'] }] });
  const dialog = within(await screen.findByRole('dialog', { name: 'Restricted Server' }));
  expect(dialog.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['General', 'Access', 'Renewal', 'Agent connection']);
  expect(dialog.getByRole('tab', { selected: true })).toHaveTextContent('General');
  expect(dialog.queryByText('Management URL')).not.toBeInTheDocument();
  expect(dialog.queryByText('Expiry date')).not.toBeInTheDocument();

  await user.click(dialog.getByRole('tab', { name: 'Access' }));
  expect(within(dialog.getByRole('tabpanel', { name: 'Access' })).getByText('—')).toBeVisible();
  await user.click(dialog.getByRole('tab', { name: 'Renewal' }));
  const renewal = within(dialog.getByRole('tabpanel', { name: 'Renewal' }));
  expect(renewal.getByText('Expired')).toBeVisible();
  expect(renewal.queryByText('Price')).not.toBeInTheDocument();
  expect(dialog.queryByText('Related domains')).not.toBeInTheDocument();
  expect(dialog.queryByText('Notes')).not.toBeInTheDocument();
  expect(dialog.queryByText('Updated')).not.toBeInTheDocument();
  expect(requests.filter((path) => !['authorization/permissions', 'inventory/servers/formFields'].includes(path))).toEqual([`inventory/servers/${id}`]);
});

it('defers related, maintenance and Agent reads until their tabs are selected', async () => {
  const user = userEvent.setup();
  const serverPath = `inventory/servers/${id}`;
  const agentPath = `hostAgents/${id}`;
  const agent: HostAgent = {
    serverId: id, state: 'online', version: '1.2.3', lastSeen: null, inviteExpiresAt: null, os: 'linux', arch: 'amd64', build: 'standard',
    config: { revision: 1, intervalSeconds: null, appliedRevision: 1, effectiveIntervalSeconds: 30 }, update: null, monitoringSupported: true,
    capabilities: { bind: false, configure: true, update: false, history: false },
  };
  const lists = [
    'inventory/servers/choices/domains', 'inventory/deployments', 'inventory/dockers', `${serverPath}/maintenance`, agentPath, `${agentPath}/monitoring`,
  ];
  const requests = await renderDetail('/servers', 'servers', { name: 'Monitored Server', notes: null, domains: ['domain-1'] }, {
    permissions: [
      { resource: { type: 'page', id: 'infraBook.servers' }, actions: ['access'] },
      { resource: { type: 'settings', id: 'infraBook.hostAgents' }, actions: ['read'] },
      { resource: { type: 'page', id: 'infraBook.deployments' }, actions: ['access'] },
      { resource: { type: 'composite', id: 'infraBook.deployments' }, actions: ['view'] },
      { resource: { type: 'page', id: 'infraBook.dockers' }, actions: ['access'] },
    ],
    data: {
      'inventory/servers/choices/domains': { data: [{ id: 'domain-1', label: 'main.example.test' }], meta: { total: 1 } },
      'inventory/deployments': { data: [{ id: 'deployment-1', subdomain: 'console' }], meta: { total: 1 } },
      [`${serverPath}/maintenance`]: { data: [], meta: { total: 0 } },
      [agentPath]: { data: agent },
    },
  });
  const dialog = within(await screen.findByRole('dialog', { name: 'Monitored Server' }));
  const reads = () => requests.filter((path) => lists.includes(path));
  expect(reads()).toEqual([]);

  await user.click(dialog.getByRole('tab', { name: 'Relations' }));
  const related = within(dialog.getByRole('tabpanel', { name: 'Relations' }));
  expect(await related.findByText('main.example.test')).toBeVisible();
  expect(await related.findByText('console')).toBeVisible();
  expect(related.queryByRole('region', { name: 'Docker inventory' })).not.toBeInTheDocument();
  expect(related.queryByRole('button', { name: 'New deployment' })).not.toBeInTheDocument();
  expect(reads().sort()).toEqual(['inventory/deployments', 'inventory/servers/choices/domains']);

  await user.click(dialog.getByRole('tab', { name: 'Maintenance' }));
  const maintenance = within(dialog.getByRole('tabpanel', { name: 'Maintenance' }));
  expect(await maintenance.findByText('No manual maintenance records yet.')).toBeVisible();
  expect(maintenance.queryByRole('button', { name: 'Record maintenance' })).not.toBeInTheDocument();
  expect(reads()).toContain(`${serverPath}/maintenance`);

  await user.click(dialog.getByRole('tab', { name: 'Agent connection' }));
  const connection = within(dialog.getByRole('tabpanel', { name: 'Agent connection' }));
  expect(await connection.findByText('1.2.3')).toBeVisible();
  expect(connection.queryByRole('button', { name: 'Revoke access' })).not.toBeInTheDocument();
  expect(reads()).toContain(agentPath);
  expect(reads()).not.toContain(`${agentPath}/monitoring`);
  expect(connection.getByRole('link', { name: 'View monitoring' })).toHaveAttribute('href', `/agents/monitoring?server=${id}`);
  expect(connection.getByRole('button', { name: 'Manage this Agent' })).toHaveAttribute('href', `/settings/host-agents?server=${id}`);
  expect(dialog.queryByRole('tab', { name: 'Monitoring' })).not.toBeInTheDocument();
});

it('opens the related panel behind a directly linked deployment form and keeps the tab on close', async () => {
  const user = userEvent.setup();
  await renderDetail('/servers', 'servers', { name: 'Linked Server' }, {
    child: '/deployments/new', search: '?q=linked',
    permissions: [
      { resource: { type: 'page', id: 'infraBook.deployments' }, actions: ['access'] },
      { resource: { type: 'composite', id: 'infraBook.deployments' }, actions: ['view', 'create'] },
    ],
    data: {
      'inventory/deployments': { data: [], meta: { total: 0 } },
      'inventory/deployments/choices/server': { data: [{ id, label: 'Linked Server' }], meta: { total: 1 } },
    },
  });
  expect(await screen.findByRole('button', { name: 'Server', exact: true })).toBeDisabled();
  const editor = within(screen.getByRole('dialog', { name: 'New deployment' }));
  await user.click(editor.getByRole('button', { name: 'Cancel' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Linked Server' }));
  expect(dialog.getByRole('tab', { selected: true })).toHaveTextContent('Relations');
  const panel = within(dialog.getByRole('tabpanel', { name: 'Relations' }));
  expect(await panel.findByText('No domain deployments yet.')).toBeVisible();
  expect(panel.getByRole('button', { name: 'New deployment' })).toHaveAttribute('href', `/servers/${id}/deployments/new?q=linked`);
});

it('retains the maintenance tab when closing its dialog launched from the tab or by direct URL', async () => {
  const user = userEvent.setup();
  const path = `inventory/servers/${id}/maintenance`;
  const requests = await renderDetail('/servers', 'servers', { name: 'Maintained Server', notes: null, allowedActions: { edit: true } }, {
    child: '/maintenance',
    permissions: [{ resource: { type: 'composite', id: 'infraBook.servers' }, actions: ['view', 'edit'] }],
    data: { [path]: { data: [], meta: { total: 0 } } },
  });
  expect(await screen.findByRole('textbox', { name: 'Summary' })).toBeVisible();
  const editor = within(screen.getByRole('dialog', { name: 'Manual maintenance' }));
  await user.click(editor.getByRole('button', { name: 'Cancel' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Maintained Server' }));
  expect(dialog.getByRole('tab', { selected: true })).toHaveTextContent('Maintenance');
  const panel = within(dialog.getByRole('tabpanel', { name: 'Maintenance' }));
  expect(await panel.findByText('No manual maintenance records yet.')).toBeVisible();
  expect(requests).toContain(path);
  await user.click(await panel.findByRole('button', { name: 'Record maintenance' }));
  expect(await screen.findByRole('textbox', { name: 'Summary' })).toBeVisible();
  const reopened = within(screen.getByRole('dialog', { name: 'Manual maintenance' }));
  await user.click(reopened.getByRole('button', { name: 'Cancel' }));
  expect(await dialog.findByRole('tab', { name: 'Maintenance', selected: true })).toBeVisible();
});

it('keeps inventory overwrite settings and reported disk notes in Agent connection, not hardware configuration', async () => {
  const user = userEvent.setup();
  await renderDetail('/servers', 'servers', { name: 'Windows Server', cpu: 4, agentInventorySync: true, agentNotes: 'Windows\n\nC:\\  22.76 / 25.77 GB' });
  const dialog = within(await screen.findByRole('dialog', { name: 'Windows Server' }));
  const hint = 'Disk volumes: used space / total capacity.';
  expect(dialog.queryByText(hint)).not.toBeInTheDocument();
  await user.click(dialog.getByRole('tab', { name: 'Configuration' }));
  expect(dialog.getByRole('tabpanel', { name: 'Configuration' })).not.toHaveTextContent('Update inventory from Agent');
  await user.click(dialog.getByRole('tab', { name: 'Agent connection' }));
  const panel = within(dialog.getByRole('tabpanel', { name: 'Agent connection' }));
  expect(panel.getByText('Update inventory from Agent').nextElementSibling).toHaveTextContent('Yes');
  expect(panel.queryByRole('link', { name: 'View monitoring' })).not.toBeInTheDocument();
  expect(panel.getByText(/C:\\\s+22\.76 \/ 25\.77 GB/u)).toBeVisible();
  expect(panel.getByText(hint)).toBeVisible();
});
