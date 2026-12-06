import { apiClientToken } from '@nocobase/app-client';
import { AuthenticationProvider, authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import { AuthorizationClient, authorizationClientToken } from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import zhCN from '../../client/locales/zh-CN.js';
import { AgentPanel } from '../../client/pages/host-agents/panel.js';
import type { AgentUpdate, HostAgent } from '../../client/pages/host-agents/model.js';
import type { MonitoringData, MonitoringPolicy } from '../../client/pages/host-agents/monitoring-model.js';
import HostAgentSettings from '../../client/pages/settings/host-agents/index.js';
import AgentOverviewPage from '../../client/pages/host-agents/overview.js';
import AgentHealthPage from '../../client/pages/host-agents/health.js';
import AgentMonitoringPage from '../../client/pages/host-agents/monitoring-page.js';
import AgentChartEditor from '../../client/pages/host-agents/chart-editor.js';

const id = 'ab8aacaa-4a5d-4893-8910-bbcae26c590b';
const otherId = 'ab8aacaa-4a5d-4893-8910-bbcae26c590c';
const path = `hostAgents/${id}`;
const lastSeen = '2026-12-02T12:00:00.000Z';
const inviteExpiresAt = '2099-12-02T12:05:00.000Z';
const token = 'one-time-e2e-fixture';
const settings = '/settings/host-agents';
const resourceSnapshot = {
  cpuPercent: 0, memoryPercent: null, rootDiskPercent: 37.5, reportedAt: '2026-12-02T11:59:45.000Z', stale: false,
} satisfies NonNullable<HostAgent['resourceSnapshot']>;

function state(overrides: Partial<HostAgent> = {}): HostAgent {
  return {
    serverId: id, state: 'offline', version: '1.0.0', lastSeen, inviteExpiresAt: null, os: 'linux', arch: 'amd64', build: 'standard',
    config: { revision: 3, intervalSeconds: 30, appliedRevision: 3, effectiveIntervalSeconds: 30 },
    update: null,
    capabilities: { bind: false, configure: false, update: false, history: false },
    ...overrides,
  };
}

async function renderAgent({ initial, route = '/detail', serverAccess = true, signedIn = false, locale = 'en-US', respond }: {
  initial: HostAgent;
  route?: string;
  signedIn?: boolean;
  serverAccess?: boolean;
  locale?: 'en-US' | 'zh-CN';
  respond?: (request: Request, read: () => HostAgent, change: (agent: HostAgent) => void) => Response | Promise<Response> | undefined;
}) {
  let agent = initial;
  const requests: string[] = [];
  await renderWithApp(
    <AuthenticationProvider>
      <Routes>
        <Route path='/agents' element={<AgentOverviewPage />}>
          <Route path='charts/new' element={<AgentChartEditor />} />
          <Route path='charts/:chartId/edit' element={<AgentChartEditor />} />
        </Route>
        <Route path='/agents/monitoring' element={<AgentMonitoringPage />} />
        <Route path='/agents/health' element={<AgentHealthPage />} />
        <Route path='/detail' element={<AgentPanel serverId={id} />} />
        <Route path={settings} element={<HostAgentSettings />} />
      </Routes>
    </AuthenticationProvider>,
    {
      route,
      namespace: 't-one',
      namespaces: { 't-one': {
        'en-US': async () => ({ default: enUS }),
        'zh-CN': async () => ({ default: zhCN }),
      } },
      locale,
      fetch: async (request) => {
        const url = new URL(request.url);
        requests.push(`${request.method} ${url.pathname}${url.search}`);
        const response = await respond?.(request, () => agent, (next) => { agent = next; });
        if (response) return response;
        return answerApi(({ method, path: target }) => {
          if (method !== 'GET') return new Response(null, { status: 404 });
          if (target === 'authorization/permissions') {
            return { data: { unrestricted: false, permissions: [
              { resource: { type: 'settings', id: 'infraBook.hostAgents' }, actions: ['read'] },
              ...(serverAccess ? [
                { resource: { type: 'page', id: 'infraBook.servers' }, actions: ['access'] },
                { resource: { type: 'composite', id: 'infraBook.servers' }, actions: ['view'] },
              ] : []),
              ...(agent.capabilities.update ? [{ resource: { type: 'composite', id: 'infraBook.hostAgents' }, actions: ['update'] }] : []),
            ] } };
          }
          if (target === path) return { data: agent };
          if (target === `${path}/history`) return { data: [], meta: { total: 0 } };
          if (target === `inventory/servers/${id}`) return { data: { id, name: 'Linux A' } };
          if (target === `inventory/servers/${otherId}`) return new Response(null, { status: 404 });
          if (url.pathname.endsWith('/inventory/servers')) return { data: [{ id, name: 'Linux A' }, { id: otherId, name: 'Linux B' }], meta: { total: 2 } };
          if (url.pathname.endsWith('/hostAgents/boundServers')) return { data: [{ id, name: 'Linux A', os: agent.os }] };
          if (url.pathname.endsWith('/hostAgents')) return { data: { [id]: agent } };
          return new Response(null, { status: 404 });
        })(request);
      },
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession: async () => ({ data: signedIn ? { user: { id }, session: { id: 'agent-test' } } : null }) });
        app.container.singleton(authorizationClientToken, (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
      },
    },
  );
  return requests;
}

it('shows the last known heartbeat without implying a server outage or enabling writes for a viewer', async () => {
  const lastProfile = '2026-12-02T11:57:00.000Z';
  await renderAgent({ initial: state({ inventoryProfileReportedAt: lastProfile, update: { id: 'op', version: '1.1.0', status: 'unknown', updatedAt: lastSeen, enabled: true } }) });
  const panel = within(await screen.findByRole('region', { name: 'Host Agent' }));
  expect(panel.getByText('Heartbeat lost')).toBeVisible();
  expect(panel.getByText('Heartbeats have stopped. This does not mean the server is down.')).toBeVisible();
  expect(panel.getByText('1.0.0')).toBeVisible();
  expect(panel.getByText('Result unknown')).toBeVisible();
  expect(panel.getByText('Last heartbeat received').nextElementSibling?.firstElementChild).toHaveAttribute('datetime', lastSeen);
  expect(panel.getByText('Last server inventory report').nextElementSibling?.firstElementChild).toHaveAttribute('datetime', lastProfile);
  expect(panel.queryByRole('button', { name: 'Revoke access' })).toBeNull();
  expect(panel.queryByRole('link', { name: 'Manage this Agent' })).toBeNull();
});

it('refreshes a Linux resource snapshot in place for a scoped viewer and distinguishes stale data from heartbeat loss', async () => {
  const initial = state({ state: 'online' });
  let current = initial;
  await renderAgent({
    initial,
    respond: (request) => {
      if (request.method === 'GET' && new URL(request.url).pathname.endsWith(`/${path}`)) {
        return Response.json({ data: current });
      }
    },
  });
  const panel = within(await screen.findByRole('region', { name: 'Host Agent' }));
  const resources = within(panel.getByRole('region', { name: 'Resource snapshot' }));
  expect(resources.getByText('No resource sample reported yet.')).toBeVisible();
  expect(resources.queryByText('CPU usage')).toBeNull();

  current = { ...initial, resourceSnapshot };
  fireEvent(document, new Event('visibilitychange'));
  expect((await resources.findByText('CPU usage')).nextElementSibling).toHaveTextContent(/^0%$/u);
  expect(resources.getByText('Memory usage').nextElementSibling).toHaveTextContent(/^—$/u);
  expect(resources.getByText('Root filesystem (/) usage').nextElementSibling).toHaveTextContent(/^37\.5%$/u);
  const timestamp = resources.getByText('Sample reported at').nextElementSibling?.firstElementChild;
  expect(timestamp).toBeVisible();
  expect(timestamp).toHaveAttribute('datetime', '2026-12-02T11:59:45.000Z');
  expect(resources.queryByText('Stale')).toBeNull();
  expect(resources.queryByText('No resource sample reported yet.')).toBeNull();

  current = { ...initial, resourceSnapshot: { ...resourceSnapshot, stale: true } };
  fireEvent(document, new Event('visibilitychange'));
  expect(await resources.findByText('Stale')).toBeVisible();
  expect(panel.getByText('Online')).toBeVisible();
  expect(resources.getByText('Root filesystem (/) usage').nextElementSibling).toHaveTextContent(/^37\.5%$/u);
  expect(resources.getByText('Sample reported at').nextElementSibling?.firstElementChild).toHaveAttribute('datetime', '2026-12-02T11:59:45.000Z');

  current = { ...initial, resourceSnapshot: null };
  fireEvent(document, new Event('visibilitychange'));
  expect(await resources.findByText('No resource sample reported yet.')).toBeVisible();
  expect(resources.queryByText('Stale')).toBeNull();
});

it('uses the app locale for resource labels', async () => {
  await renderAgent({
    initial: state({ state: 'online', resourceSnapshot: { ...resourceSnapshot, stale: true } }),
    locale: 'zh-CN',
  });
  const resources = within(await screen.findByRole('region', { name: '资源快照' }));
  expect(resources.getByText('已过期')).toBeVisible();
  expect(resources.getByText('采集上报时间')).toBeVisible();
  expect(resources.getByText('根文件系统（/）使用率').nextElementSibling).toHaveTextContent(/^37\.5%$/u);
});

it.each([
  { location: 'management settings', route: `${settings}?server=${id}`, overrides: {}, connection: 'Online' },
  { location: 'a Windows binding', route: '/detail', overrides: { os: 'windows' }, connection: 'Online' },
  { location: 'an unbound server', route: '/detail', overrides: { state: 'unbound' as const }, connection: 'Not connected' },
  { location: 'a revoked binding', route: '/detail', overrides: { state: 'revoked' as const }, connection: 'Revoked' },
])('omits resource snapshots in $location', async ({ route, overrides, connection }) => {
  await renderAgent({ initial: state({ state: 'online', resourceSnapshot, ...overrides }), route });
  const panel = within(await screen.findByRole('region', { name: 'Host Agent' }));
  expect(panel.getByText(connection)).toBeVisible();
  expect(panel.queryByRole('region', { name: 'Resource snapshot' })).toBeNull();
});

it('scopes the settings list to the visible page in one status request and never loads an inaccessible Agent detail', async () => {
  const user = userEvent.setup();
  const requests = await renderAgent({ initial: state(), route: settings });
  const first = await screen.findByRole('link', { name: 'Linux A' });
  const second = screen.getByRole('link', { name: 'Linux B' });
  expect(await within(first.closest('li')!).findByText('Heartbeat lost')).toBeVisible();
  expect(within(second.closest('li')!).queryByText('Not connected')).toBeNull();
  expect(requests.filter((request) => request.includes('/hostAgents?')).map((request) => new URLSearchParams(request.split('?')[1]).get('serverIds'))).toEqual([`${id},${otherId}`]);
  await user.click(second);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(requests.some((request) => request.endsWith(`/hostAgents/${otherId}`))).toBe(false);
});

it('does not query inventory or Agent data with a settings grant but without the servers page grant', async () => {
  const requests = await renderAgent({ initial: state(), route: `${settings}?server=${id}`, serverAccess: false });
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(requests.some((request) => /\/(?:inventory|hostAgents)\//u.test(request))).toBe(false);
});

it('shows the invitation once without embedding it in the login command and revokes with confirmation', async () => {
  const user = userEvent.setup();
  const mutations: { method: string; body: unknown; key: string | null }[] = [];
  await renderAgent({
    initial: state({ state: 'unbound', version: null, lastSeen: null, capabilities: { bind: true, configure: false, update: false, history: false } }),
    respond: async (request, read, change) => {
      const endpoint = new URL(request.url).pathname;
      if (request.method !== 'POST' || !endpoint.includes(`/${path}/`)) return;
      mutations.push({ method: endpoint.split('/').at(-1)!, body: await request.json(), key: request.headers.get('Idempotency-Key') });
      if (endpoint.endsWith('/invite')) {
        change({ ...read(), inviteExpiresAt });
        return Response.json({ data: { token, expiresAt: inviteExpiresAt } });
      }
      const revoked = { ...read(), state: 'revoked', inviteExpiresAt: null } as const;
      change(revoked);
      return Response.json({ data: revoked });
    },
  });
  await user.click(await screen.findByRole('button', { name: 'Create invitation' }));
  expect(await screen.findByRole('textbox', { name: 'One-time invitation token' })).toHaveValue(token);
  expect(screen.getByText(/t-one-agent login --server/)).not.toHaveTextContent(token);
  await user.click(screen.getByRole('button', { name: 'Hide token' }));
  expect(screen.queryByDisplayValue(token)).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Revoke access' }));
  const confirmation = within(await screen.findByRole('alertdialog', { name: 'Revoke this Agent’s access?' }));
  expect(mutations).toEqual([{ method: 'invite', body: {}, key: null }]);
  await user.click(confirmation.getByRole('button', { name: 'Revoke access' }));
  expect(await screen.findByText('Revoked')).toBeVisible();
  expect(mutations[1]).toEqual({ method: 'revoke', body: {}, key: expect.stringMatching(/^\d{13}\.[0-9a-f-]+$/u) });
});

it('validates input, sends a cleared override with its revision, and can pause the assigned update', async () => {
  const user = userEvent.setup();
  const writes: { endpoint: string; body: unknown; key: string | null }[] = [];
  const requests = await renderAgent({
    initial: state({ state: 'online', capabilities: { bind: false, configure: true, update: true, history: true } }),
    route: `${settings}?server=${id}`,
    respond: async (request, read, change) => {
      if (request.method !== 'PUT') return;
      const endpoint = new URL(request.url).pathname.split('/').at(-1)!;
      const body = await request.json() as { intervalSeconds: number | null; version: string | null };
      writes.push({ endpoint, body, key: request.headers.get('Idempotency-Key') });
      const old = read();
      if (endpoint === 'config') change({ ...old, config: { ...old.config, revision: 4, intervalSeconds: body.intervalSeconds } });
      else {
        const update: AgentUpdate = { id: 'op', version: body.version ?? '1.2.3', status: body.version ? 'waiting' : 'paused', updatedAt: lastSeen, enabled: body.version !== null };
        change({ ...old, update });
      }
      return Response.json({ data: read() });
    },
  });
  const interval = await screen.findByRole('textbox', { name: 'Heartbeat interval override (seconds)' });
  await user.clear(interval);
  await user.type(interval, '4');
  expect(screen.getByRole('button', { name: 'Save heartbeat configuration' })).toBeDisabled();
  expect(writes).toEqual([]);
  await user.clear(interval);
  await user.click(screen.getByRole('button', { name: 'Save heartbeat configuration' }));
  expect(await screen.findByText('The Agent has not confirmed the saved revision.')).toBeVisible();
  expect(requests.some((request) => request.includes(`${path}/history`))).toBe(false);
  const version = screen.getByRole('textbox', { name: 'Target version' });
  await user.type(version, '1.2.3-rc.1');
  expect(screen.getByRole('button', { name: 'Set target version' })).toBeDisabled();
  await user.clear(version);
  await user.type(version, '1.2.3');
  await user.click(screen.getByRole('button', { name: 'Set target version' }));
  await user.click(await screen.findByRole('button', { name: 'Pause updates' }));
  await waitFor(() => expect(screen.getByText('Paused')).toBeVisible());
  expect(writes).toEqual([
    { endpoint: 'config', body: { intervalSeconds: null, expectedRevision: 3 }, key: expect.any(String) },
    { endpoint: 'update', body: { version: '1.2.3' }, key: expect.any(String) },
    { endpoint: 'update', body: { version: null }, key: expect.any(String) },
  ]);
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  expect(await screen.findByText('No Agent activity has been recorded for this server.')).toBeVisible();
  expect(screen.queryByRole('textbox', { name: 'Target version' })).not.toBeInTheDocument();
  expect(new Set(writes.map(({ key }) => key)).size).toBe(3);
});

it('submits an update wave only for selected, scoped servers and shows the wave receipt instead of claiming success', async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  await renderAgent({
    initial: state({ canUpdate: true, capabilities: { bind: false, configure: false, update: true, history: false } }),
    route: settings,
    respond: async (request) => {
      if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/hostAgents/updateWaves')) return;
      writes.push({ body: await request.json(), key: request.headers.get('Idempotency-Key') });
      return Response.json({ data: { waveId: 'wave-test-1', serverIds: [id] } });
    },
  });
  const include = await screen.findByRole('checkbox', { name: 'Include Linux A in the update wave' });
  expect(screen.queryByRole('checkbox', { name: 'Include Linux B in the update wave' })).toBeNull();
  await user.click(include);
  await user.type(screen.getByRole('textbox', { name: 'Target version' }), '1.2.3');
  await user.click(screen.getByRole('button', { name: 'Set target for selected servers' }));
  expect(await screen.findByText('Wave wave-test-1 was recorded. Servers selected: 1. Check the result on each server.')).toBeVisible();
  expect(screen.getByRole('checkbox', { name: 'Include Linux A in the update wave' })).not.toBeChecked();
  expect(writes).toEqual([{ body: { serverIds: [id], version: '1.2.3' }, key: expect.stringMatching(/^\d{13}\.[0-9a-f-]+$/u) }]);
});

it('assigns an exact signed release candidate for a test Agent, not a stable or malformed version', async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  await renderAgent({
    initial: state({ state: 'online', previewUpdates: true, capabilities: { bind: false, configure: false, update: true, history: false } }),
    route: `${settings}?server=${id}`,
    locale: 'zh-CN',
    respond: async (request, read, change) => {
      if (request.method !== 'PUT' || !new URL(request.url).pathname.endsWith(`/${path}/update`)) return;
      const input = await request.json() as { version: string };
      writes.push(input);
      change({ ...read(), update: { id: 'op', version: input.version, status: 'waiting', updatedAt: lastSeen, enabled: true } });
      return Response.json({ data: read() });
    },
  });
  const field = await screen.findByRole('textbox', { name: '目标版本' });
  const assign = screen.getByRole('button', { name: '设置目标版本' });
  expect(field).toHaveAccessibleDescription(/测试 Agent 不接收正式更新/u);
  await user.type(field, '1.2.3');
  expect(assign).toBeDisabled();
  await user.type(field, '-rc.01');
  expect(assign).toBeDisabled();
  expect(writes).toEqual([]);
  await user.clear(field);
  await user.type(field, '1.2.3-rc.1');
  await user.click(assign);
  expect(await screen.findByText('等待更新')).toBeVisible();
  expect(writes).toEqual([{ version: '1.2.3-rc.1' }]);
});

it('identifies test Agents and prevents mixed-channel wave assignment without preventing pause', async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  await renderAgent({
    initial: state({ canUpdate: true, previewUpdates: true, capabilities: { bind: false, configure: false, update: true, history: false } }),
    route: settings,
    respond: async (request, read) => {
      const pathname = new URL(request.url).pathname;
      if (request.method === 'GET' && pathname.endsWith('/hostAgents')) {
        return Response.json({ data: { [id]: read(), [otherId]: state({ serverId: otherId, canUpdate: true, previewUpdates: false }) } });
      }
      if (request.method !== 'POST' || !pathname.endsWith('/hostAgents/updateWaves')) return;
      writes.push(await request.json());
      return Response.json({ data: { waveId: 'wave-rc', serverIds: [id] } });
    },
  });
  expect(await screen.findByText('Test Agent · prerelease updates')).toBeVisible();
  await user.click(screen.getByRole('checkbox', { name: 'Include Linux A in the update wave' }));
  const field = screen.getByRole('textbox', { name: 'Target version' });
  const assign = screen.getByRole('button', { name: 'Set target for selected servers' });
  await user.type(field, '1.2.3-rc.1');
  await user.click(screen.getByRole('checkbox', { name: 'Include Linux B in the update wave' }));
  expect(field).toBeDisabled();
  expect(field).toHaveAccessibleDescription(/Select either standard Agents or test Agents/u);
  expect(assign).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Pause selected servers' })).toBeEnabled();
  expect(writes).toEqual([]);
  await user.click(screen.getByRole('checkbox', { name: 'Include Linux B in the update wave' }));
  await user.click(assign);
  expect(await screen.findByText('Wave wave-rc was recorded. Servers selected: 1. Check the result on each server.')).toBeVisible();
  expect(writes).toEqual([{ serverIds: [id], version: '1.2.3-rc.1' }]);
});

const monitoringPath = `/${path}/monitoring`;
const monitorEnd = Date.parse(lastSeen);
const monitorWindow = { windowStart: monitorEnd - 86_400_000, windowEnd: monitorEnd, serverNow: monitorEnd };
const monitorUrl = 'https://www.nocobase.com/';
const monitorPolicy: MonitoringPolicy = {
  revision: 3,
  processNames: ['nginx', 'worker'],
  probeUrls: [monitorUrl],
  thresholds: { cpu: 75, memory: null, disk: null },
  notify: false,
};

it('reads scoped monitoring history, selects samples across a gap, and distinguishes stale, missing and unknown data', async () => {
  const user = userEvent.setup();
  const data: MonitoringData = {
    ...monitorWindow,
    policy: monitorPolicy,
    live: {
      at: monitorEnd - 60_000, receivedAt: monitorEnd - 40_000, revision: 3, stale: true,
      resources: null,
      processes: {
        complete: false,
        tracked: [{ name: 'nginx', state: 'running' }],
        cpu: [{ pid: 12, name: 'nginx', cpuPercent: 5, rssBytes: 2_097_152 }],
        memory: [{ pid: 12, name: 'nginx', cpuPercent: 5, rssBytes: 2_097_152 }],
      },
      probes: [{ url: monitorUrl, status: 302, durationMs: 123, error: null }],
    },
    historical: [
      { at: monitorEnd - 240_000, spanSeconds: 60, cpu: { avg: 0, min: 0, max: 0, count: 1 }, memory: null, disk: null },
      { at: monitorEnd - 60_000, spanSeconds: 60, cpu: { avg: 28, min: 28, max: 28, count: 1 }, memory: null, disk: null },
    ],
    events: [
      { id: 'process-fault', key: 'process:worker', at: monitorEnd - 120_000, state: 'fault' },
      { id: 'probe-recovered', key: `probe:${monitorUrl}`, at: monitorEnd - 60_000, state: 'recovered' },
    ],
  };
  const requests = await renderAgent({
    initial: state({ state: 'online', monitoringSupported: true }),
    route: `/agents/monitoring?server=${id}`,
    respond: (request) => {
      const url = new URL(request.url);
      if (!url.pathname.endsWith(monitoringPath)) return;
      return Response.json({ data: url.searchParams.get('days') === '1' ? data : { ...data, historical: [], events: [] } });
    },
  });
  const monitoring = within(await screen.findByRole('region', { name: 'Host monitoring' }));
  expect(await monitoring.findByRole('img', { name: 'Resource usage over time' })).toHaveAccessibleDescription(/Gaps indicate missing measurements/u);
  expect(monitoring.getByText('Avg 28% · Min 28% · Max 28%')).toBeVisible();
  await user.click(monitoring.getByRole('button', { name: 'Older sample' }));
  expect(monitoring.getByText('Avg 0% · Min 0% · Max 0%')).toBeVisible();
  expect(monitoring.getByRole('button', { name: 'Older sample' })).toBeDisabled();

  const latest = within(monitoring.getByRole('region', { name: 'Latest monitoring report' }));
  expect(latest.getByText('Stale report')).toBeVisible();
  expect(latest.getByText('Received at').nextElementSibling?.firstElementChild).toHaveAttribute('datetime', new Date(monitorEnd - 40_000).toISOString());
  expect(latest.getByText('Sample age').nextElementSibling).toHaveTextContent('1 minute ago');
  await user.click(monitoring.getByText('Processes and health'));
  expect(monitoring.getByText('worker', { exact: true }).closest('li')).toHaveTextContent('Unknown');
  expect(monitoring.getByText('Failed (HTTP 302)').parentElement).toHaveTextContent(/Latency: 123\s*ms/u);
  expect(monitoring.getByText('Top processes by resident memory (RSS)').parentElement).toHaveTextContent('2 MiB');
  const events = within(monitoring.getByRole('region', { name: 'Fault and recovery events' }));
  expect(events.getByText('Process: worker').closest('li')).toHaveTextContent('Fault');
  expect(events.getByText(`HTTPS probe: ${monitorUrl}`).closest('li')).toHaveTextContent('Recovered');

  const range = monitoring.getByRole('combobox', { name: 'History range' });
  expect(range).toHaveTextContent('Last 24 hours');
  await user.click(range);
  await user.click(await screen.findByRole('option', { name: 'Last 7 days' }));
  expect(await monitoring.findByText('No resource samples in this range.')).toBeVisible();
  expect(monitoring.queryByRole('img', { name: 'Resource usage over time' })).not.toBeInTheDocument();
  await user.click(range);
  await user.click(await screen.findByRole('option', { name: 'Last 30 days' }));
  expect(await monitoring.findByText('No resource samples in this range.')).toBeVisible();
  await user.click(range);
  await user.click(await screen.findByRole('option', { name: 'Last 365 days' }));
  expect(await monitoring.findByText('No resource samples in this range.')).toBeVisible();
  expect(requests.filter((request) => request.includes(monitoringPath))).toEqual([
    `GET /api${monitoringPath}?days=1&telemetry=catalog`, `GET /api${monitoringPath}?days=7&telemetry=catalog`, `GET /api${monitoringPath}?days=30&telemetry=catalog`,
    `GET /api${monitoringPath}?days=365&telemetry=catalog`,
  ]);
});

it('applies a custom history window only when both endpoints are valid', async () => {
  const user = userEvent.setup();
  const ranges: URLSearchParams[] = [];
  await renderAgent({ initial: state({ state: 'online', monitoringSupported: true }), route: `/agents/monitoring?server=${id}`, respond(request) {
    const url = new URL(request.url);
    if (!url.pathname.endsWith(monitoringPath)) return;
    const { searchParams } = url;
    ranges.push(searchParams);
    const from = searchParams.get('from');
    const to = searchParams.get('to');
    return Response.json({ data: { ...monitorWindow, ...(from && to ? { windowStart: Date.parse(from), windowEnd: Date.parse(to) } : {}),
      policy: monitorPolicy, live: null, events: [], historical: from ? [
        { at: Date.parse(from) + 60_000, spanSeconds: 60, cpu: { avg: 19, min: 12, max: 25, count: 2 }, memory: null, disk: null },
      ] : [],
    } });
  } });
  const range = await screen.findByRole('combobox', { name: 'History range' });
  await user.click(range);
  await user.click(await screen.findByRole('option', { name: 'Last 3 hours' }));
  await waitFor(() => expect(ranges.at(-1)?.get('hours')).toBe('3'));
  await user.click(range);
  await user.click(await screen.findByRole('option', { name: 'Custom range' }));
  const startTime = screen.getByLabelText<HTMLInputElement>('Start time');
  const initialTime = startTime.value;
  fireEvent.change(startTime, { target: { value: '' } });
  const apply = screen.getByRole('button', { name: 'Apply range' });
  expect(apply).toBeDisabled();
  expect(ranges.some((query) => query.has('from'))).toBe(false);
  fireEvent.change(startTime, { target: { value: initialTime } });
  await user.click(apply);
  const chart = await screen.findByRole('img', { name: 'Resource usage over time' });
  expect(within(chart.closest('figure')!).getByText('Avg 19% · Min 12% · Max 25%')).toBeVisible();
  expect(ranges.at(-1)?.get('to')).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:00\.000Z$/u);
  expect(Date.parse(ranges.at(-1)?.get('to') ?? '') - Date.parse(ranges.at(-1)?.get('from') ?? '')).toBe(10_800_000);
});

it('shows latest capacity totals and individual volumes and keeps each telemetry history source distinct', async () => {
  const user = userEvent.setup();
  const key = 'network:0123456789abcdef';
  const ethernet = { id: '0123456789abcdef', name: 'Ethernet', rxBytes: 1024, txBytes: 0,
    rxBytesPerSecond: 0, txBytesPerSecond: null, rxLinkBitsPerSecond: 1_000_000_000, txLinkBitsPerSecond: null };
  const rootKey = 'volume:0123456789abcdef';
  const totalKey = 'volume:total';
  const volumes = [
    { id: rootKey.slice(7), name: 'C:', totalBytes: 2048, usedBytes: 1024 },
    { id: '1234567890abcdef', name: 'D:', totalBytes: 6144, usedBytes: 1024 },
  ];
  const fresh = { at: monitorEnd, receivedAt: monitorEnd, stale: false, revision: 3, resources: { cpuPercent: 20, memoryPercent: null, rootDiskPercent: null },
    processes: { complete: true, cpu: [], memory: [], tracked: [] }, probes: [], telemetry: { load: null, interfaces: [ethernet], volumes, diskIo: [] } };
  const data = { os: 'windows', ...monitorWindow, policy: monitorPolicy, live: fresh, historical: [], events: [] } satisfies MonitoringData;
  const requests = await renderAgent({
    initial: state({ os: 'windows', state: 'online', monitoringSupported: true }),
    route: `/agents/monitoring?server=${id}`,
    respond: (request) => {
      const url = new URL(request.url);
      if (!url.pathname.endsWith(monitoringPath)) return;
      const selection = url.searchParams.get('telemetry');
      const choices = selection === 'catalog' ? [
        { key, name: 'Ethernet' }, { key: totalKey, name: totalKey }, { key: rootKey, name: 'C:' }, { key: 'disk:0123456789abcdef', name: 'Disk 0' },
        { key: 'processCount', name: 'processCount' }, { key: 'process:0123456789abcdef', name: 'nginx' },
      ] : [];
      const values = selection === key ? [1024, null, null, null, null, null]
        : selection === totalKey ? [37.5, 3072, 8192] : selection === rootKey ? [75, 1536, 2048]
          : selection === 'processCount' ? [42] : selection === 'process:0123456789abcdef' ? [14, 1024] : [];
      const points = values.length ? [{ at: monitorEnd - 60_000, spanSeconds: 60,
        metrics: values.map((value) => value === null ? null : { avg: value, min: value, max: value, count: 1 }) }] : [];
      const live = url.searchParams.get('days') === '7' ? { ...fresh, telemetry: { ...fresh.telemetry, volumes: [] } } : fresh;
      return Response.json({ data: { ...data, live, telemetryHistory: { choices, points } } });
    },
  });
  const latest = within(await screen.findByRole('region', { name: 'Latest monitoring report' }));
  expect(latest.getByText('Windows CPU utilization').nextElementSibling).toHaveTextContent('20%');
  const network = within(screen.getByRole('region', { name: 'Network interfaces' }));
  const liveNetwork = within(network.getByLabelText('Latest measurements'));
  expect(liveNetwork.getByText('Measured receive rate').nextElementSibling).toHaveTextContent('0 B/s');
  expect(liveNetwork.getByText('Measured send rate').nextElementSibling).toHaveTextContent('Unknown');
  expect(liveNetwork.getByText('Received since counter start').nextElementSibling).toHaveTextContent('1 KiB');
  expect(liveNetwork.getByText('Reported receive link speed').nextElementSibling).toHaveTextContent('1 Gbit/s');
  expect(screen.getByText(/Linux load averages do not apply to Windows/u)).toBeVisible();
  const ethernetGraph = await network.findByRole('img', { name: 'Interface: Ethernet' });
  expect(within(ethernetGraph.closest('figure')!).getByText('Avg 1 KiB/s · Min 1 KiB/s · Max 1 KiB/s')).toBeVisible();

  const capacity = within(screen.getByRole('region', { name: 'Volume capacity' }));
  const source = capacity.getByRole('combobox', { name: 'Volume' });
  expect(source).toHaveTextContent('Reported volume total');
  let liveCapacity = within(capacity.getByLabelText('Latest measurements'));
  expect(liveCapacity.getByText('Used space').nextElementSibling).toHaveTextContent('2 KiB');
  expect(liveCapacity.getByText('Total capacity').nextElementSibling).toHaveTextContent('8 KiB');
  expect(liveCapacity.getByText('Used capacity (%)').nextElementSibling).toHaveTextContent('25%');
  const totalGraph = await capacity.findByRole('img', { name: 'Reported volume total' });
  expect(within(totalGraph.closest('figure')!).getByText('Avg 3 KiB · Min 3 KiB · Max 3 KiB')).toBeVisible();
  expect(capacity.getByText('Avg 37.5% · Min 37.5% · Max 37.5%')).toBeVisible();
  await user.click(source);
  await user.click(await screen.findByRole('option', { name: 'Volume: C:' }));
  const volumeGraph = await capacity.findByRole('img', { name: 'Volume: C:' });
  liveCapacity = within(capacity.getByLabelText('Latest measurements'));
  expect(liveCapacity.getByText('Used capacity (%)').nextElementSibling).toHaveTextContent('50%');
  expect(within(volumeGraph.closest('figure')!).getByText('Avg 1.5 KiB · Min 1.5 KiB · Max 1.5 KiB')).toBeVisible();
  expect(capacity.getByText('Avg 75% · Min 75% · Max 75%')).toBeVisible();
  expect(ethernetGraph).toBeVisible();
  const disk = within(screen.getByRole('region', { name: 'Disk I/O' }));
  expect(await disk.findByText('No readings for this metric source in the selected period.')).toBeVisible();

  const process = within(screen.getByRole('region', { name: 'Process resources' }));
  expect(await process.findByRole('img', { name: 'Host process count' })).toBeVisible();
  expect(process.getByText('Avg 42 · Min 42 · Max 42')).toBeVisible();
  await user.click(process.getByRole('combobox', { name: 'Process metric' }));
  await user.click(await screen.findByRole('option', { name: 'Process: nginx' }));
  expect(await process.findByRole('img', { name: 'Process CPU' })).toBeVisible();
  expect(process.getByText('Avg 14% · Min 14% · Max 14%')).toBeVisible();
  expect(process.getByText('Avg 1 KiB · Min 1 KiB · Max 1 KiB')).toBeVisible();
  expect(requests).toContain(`GET /api${monitoringPath}?days=1&telemetry=disk%3A0123456789abcdef`);
  expect(requests).toContain(`GET /api${monitoringPath}?days=1&telemetry=volume%3Atotal`);
  expect(requests).toContain(`GET /api${monitoringPath}?days=1&telemetry=volume%3A0123456789abcdef`);

  await user.click(screen.getByRole('combobox', { name: 'History range' }));
  await user.click(await screen.findByRole('option', { name: 'Last 7 days' }));
  expect(await capacity.findByRole('img', { name: 'Volume: C:' })).toBeVisible();
  expect(await capacity.findByText('No recent reading for this source.')).toBeVisible();
  expect(capacity.queryByLabelText('Latest measurements')).not.toBeInTheDocument();
});

it('saves a scoped policy without fabricating an Agent acknowledgement', async () => {
  const user = userEvent.setup();
  const writes: unknown[] = [];
  let policy = monitorPolicy;
  const data: MonitoringData = { ...monitorWindow, policy, live: null, historical: [], events: [] };
  await renderAgent({
    initial: state({ state: 'online', monitoringSupported: true, capabilities: { bind: false, configure: true, update: false, history: false } }),
    route: `${settings}?server=${id}`,
    respond: async (request) => {
      if (!new URL(request.url).pathname.endsWith(monitoringPath)) return;
      if (request.method === 'GET') return Response.json({ data: { ...data, policy } });
      writes.push({ body: await request.json(), key: request.headers.get('Idempotency-Key') });
      policy = { ...monitorPolicy, revision: 4, trackedResources: ['nginx', 'db'], thresholds: { cpu: null, memory: 87.5, disk: 0 }, notify: true };
      return Response.json({ data: policy });
    },
  });
  const editor = within(await screen.findByRole('region', { name: 'Resource alerts and process resource trends' }));
  const names = await editor.findByRole('textbox', { name: 'Processes to chart for CPU and memory' });
  expect(editor.getByRole('link', { name: 'Checks' })).toHaveAttribute('href', '/agents/checks');
  expect(editor.queryByRole('textbox', { name: 'HTTPS probe URLs' })).not.toBeInTheDocument();
  const save = editor.getByRole('button', { name: 'Save monitoring policy' });
  expect(names).toHaveValue('');
  expect(save).toBeDisabled();

  await user.type(names, 'same{Enter}same');
  await user.click(save);
  expect(await editor.findByText(/Enter up to 16 distinct names/u)).toBeVisible();
  expect(writes).toEqual([]);

  await user.clear(names);
  await user.type(names, 'nginx{Enter}db');
  await user.clear(editor.getByRole('textbox', { name: 'CPU usage' }));
  await user.type(editor.getByRole('textbox', { name: 'Memory usage' }), '87.5');
  await user.type(editor.getByRole('textbox', { name: 'System volume / root filesystem usage' }), '0');
  await user.click(editor.getByRole('checkbox', { name: 'Send inbox notifications' }));
  await user.click(save);

  expect(await editor.findByText('Saved revision 4')).toBeVisible();
  expect(editor.getByText('Awaiting Agent report')).toBeVisible();
  expect(editor.queryByText('Reported by Agent')).not.toBeInTheDocument();
  expect(save).toBeDisabled();
  expect(writes).toEqual([{
    body: { expectedRevision: 3, trackedResources: ['nginx', 'db'], thresholds: { cpu: null, memory: 87.5, disk: 0 }, notify: true },
    key: expect.stringMatching(/^\d{13}\.[0-9a-f-]+$/u),
  }]);
});

it('does not request or show a monitoring editor for a visible Linux binding without configure access', async () => {
  const requests = await renderAgent({
    initial: state({ state: 'online', monitoringSupported: true }),
    route: `${settings}?server=${id}`,
  });
  const panel = within(await screen.findByRole('region', { name: 'Host Agent' }));
  expect(panel.getByText('Online')).toBeVisible();
  expect(panel.queryByRole('region', { name: 'Resource alerts and process resource trends' })).not.toBeInTheDocument();
  expect(requests.some((request) => request.includes(monitoringPath))).toBe(false);
});

it('draws only the chosen resource metric and does not query a saved chart whose server is no longer in scope', async () => {
  const chartId = 'ab8aacaa-4a5d-4893-8910-bbcae26c590d';
  const requests = await renderAgent({ initial: state(), route: '/agents', signedIn: true, respond(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/users/me/preferences')) return Response.json({ data: { 'host-agents.charts': [
      { id: chartId, serverId: id, metric: 'cpu', days: 7 },
      { id: otherId, serverId: otherId, metric: 'memory', days: 30 },
    ] } });
    if (url.pathname.endsWith('/hostAgents/boundServers')) return Response.json({ data: [{ id, name: 'Bound Linux server', os: 'linux' }] });
    if (url.pathname.endsWith(monitoringPath)) return Response.json({ data: {
      ...monitorWindow, policy: monitorPolicy, live: null, events: [], historical: [
        { at: monitorEnd - 60_000, spanSeconds: 60, cpu: { avg: 23, min: 12, max: 43, count: 2 }, memory: { avg: 78, min: 70, max: 94, count: 2 }, disk: null },
      ],
    } });
  } });
  expect(await screen.findByRole('img', { name: 'Resource usage over time' })).toBeVisible();
  expect(screen.getByText('Bound Linux server · CPU usage')).toBeVisible();
  expect(screen.getByText('Avg 23% · Min 12% · Max 43%')).toBeVisible();
  expect(screen.queryByText('Avg 78% · Min 70% · Max 94%')).not.toBeInTheDocument();
  expect(screen.getByText('This chart’s server is no longer bound or accessible to you.')).toBeVisible();
  expect(requests.filter((request) => request.includes('/monitoring?'))).toEqual([`GET /api${monitoringPath}?days=7`]);
});

it('saves and reopens an expanded chart without dropping previously saved resource preferences', async () => {
  const user = userEvent.setup();
  const legacy = { id: otherId, serverId: id, metric: 'cpu', days: 7 };
  const processKey = 'process:0123456789abcdef';
  const choices = [{ key: processKey, name: 'nginx' }];
  const writes: unknown[] = [];
  const requests = await renderAgent({ initial: state(), route: '/agents/charts/new', signedIn: true, async respond(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/users/me/preferences')) return Response.json({ data: { 'host-agents.charts': [legacy] } });
    if (url.pathname.endsWith('/users/me/preferences/host-agents.charts') && request.method === 'PUT') {
      writes.push((await request.json()).value);
      return Response.json({ data: {} });
    }
    if (!url.pathname.endsWith(monitoringPath)) return;
    const telemetry = url.searchParams.get('telemetry');
    const points = telemetry === processKey ? [{ at: monitorEnd - 60_000, spanSeconds: 10, metrics: [
      { avg: 4, min: 2, max: 7, count: 3 }, { avg: 1024, min: 1024, max: 1024, count: 3 },
    ] }] : [];
    return Response.json({ data: { ...monitorWindow, policy: monitorPolicy, live: null, historical: [], events: [], telemetryHistory: { choices, points } } });
  } });
  await screen.findByRole('dialog', { name: 'Add chart' });
  const serverSelect = await screen.findByRole('combobox', { name: 'Server' });
  await user.click(serverSelect);
  await user.click(await screen.findByRole('option', { name: 'Linux A' }));
  const form = within(await screen.findByRole('dialog', { name: 'Add chart' }));
  await user.click(form.getByRole('combobox', { name: 'History range' }));
  await user.click(await screen.findByRole('option', { name: 'Last 365 days' }));
  await waitFor(() => expect(requests).toContain(`GET /api${monitoringPath}?days=365&telemetry=catalog`));
  await user.click(form.getByRole('combobox', { name: 'Metric' }));
  await user.click(await screen.findByRole('option', { name: 'Process: nginx' }));
  await user.click(form.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add chart' })).not.toBeInTheDocument());
  expect(await screen.findByText('Linux A · Process: nginx')).toBeVisible();
  expect(await screen.findByText('Avg 4% · Min 2% · Max 7%')).toBeVisible();
  expect(writes).toEqual([[legacy, { id: expect.any(String), serverId: id, metric: processKey, days: 365 }]]);
  expect(requests).toContain(`GET /api${monitoringPath}?days=365&telemetry=process%3A0123456789abcdef`);
  await user.click(screen.getByRole('button', { name: 'Chart actions for Linux A · Process: nginx' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Edit chart' }));
  const editor = within(await screen.findByRole('dialog', { name: 'Edit chart' }));
  expect(editor.getByRole('combobox', { name: 'Server' })).toHaveTextContent('Linux A');
  expect(editor.getByRole('combobox', { name: 'History range' })).toHaveTextContent('Last 365 days');
  await user.click(editor.getByRole('combobox', { name: 'Metric' }));
  expect(await screen.findByRole('option', { name: 'Process: nginx', selected: true })).toBeVisible();
});

it('does not substitute another host when a selected server is unavailable', async () => {
  const requests = await renderAgent({ initial: state(), route: `/agents/monitoring?server=${otherId}` });
  expect(await screen.findByText(/This server has no accessible Agent binding/u)).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'Server' })).toBeEnabled();
  expect(requests).not.toContain(`GET /api/${path}`);
});

it('pins accessible servers and preserves the selected host on the legacy health URL', async () => {
  const user = userEvent.setup();
  const hiddenId = 'ab8aacaa-4a5d-4893-8910-bbcae26c590d';
  const stored: string[][] = [];
  await renderAgent({ initial: state({ version: '1.0.1' }), route: `/agents/health?server=${otherId}`, signedIn: true, async respond(request) {
    const url = new URL(request.url);
    if (url.pathname.endsWith('/users/me/preferences')) return Response.json({ data: { 'host-agents.pinned-servers': [hiddenId, id] } });
    if (url.pathname.endsWith('/users/me/preferences/host-agents.pinned-servers') && request.method === 'PUT') {
      stored.push((await request.json()).value);
      return Response.json({ data: {} });
    }
    if (url.pathname.endsWith('/hostAgents/boundServers')) return Response.json({ data: [
      { id, name: 'Linux A', os: 'linux' }, { id: otherId, name: 'Windows B', os: 'windows' },
    ] });
    if (url.pathname.endsWith(`/hostAgents/${otherId}`)) return Response.json({ data: state({ serverId: otherId, os: 'windows', version: '2.0.2' }) });
  } });

  expect(await screen.findByRole('heading', { name: 'Host monitoring', level: 1 })).toBeVisible();
  expect(await screen.findByText('2.0.2')).toBeVisible();
  const pin = await screen.findByRole('button', { name: 'Pin Windows B' });
  await waitFor(() => expect(pin).toBeEnabled());
  await user.click(pin);
  const pinned = within(screen.getByRole('region', { name: 'Pinned servers' }));
  expect(pinned.getAllByRole('button').map((button) => button.textContent)).toEqual(['Linux A', 'Windows B']);
  expect(pinned.getByRole('button', { name: 'Windows B' })).toHaveAttribute('aria-pressed', 'true');
  await waitFor(() => expect(stored).toEqual([[hiddenId, id, otherId]]));

  await user.click(pinned.getByRole('button', { name: 'Linux A' }));
  expect(await screen.findByText('1.0.1')).toBeVisible();
  expect(pinned.getByRole('button', { name: 'Linux A' })).toHaveAttribute('aria-pressed', 'true');
  const unpin = screen.getByRole('button', { name: 'Unpin Linux A' });
  await waitFor(() => expect(unpin).toBeEnabled());
  await user.click(unpin);
  await waitFor(() => expect(stored.at(-1)).toEqual([hiddenId, otherId]));
  expect(pinned.queryByRole('button', { name: 'Linux A' })).not.toBeInTheDocument();
  expect(screen.getByText('1.0.1')).toBeVisible();
});
