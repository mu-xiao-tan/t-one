import { apiClientToken } from '@nocobase/app-client';
import { AuthenticationProvider, authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import { AuthorizationClient, authorizationClientToken } from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp, type ApiCall } from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import { Route, Routes } from 'react-router';
import { expect, test, vi } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import AgentCheckDetail from '../../client/pages/agent-checks/detail.js';
import AgentChecksPage from '../../client/pages/agent-checks/index.js';
import type { Check } from '../../client/pages/agent-checks/model.js';

const first = { id: 'ae9277ed-e6f9-4924-a179-622e36b9ac2b', name: 'First Agent', os: 'linux', status: 'down', latest: null } as const;
const second = { id: '293a4ce1-ef30-4753-a605-e21dbe3baa0a', name: 'Second Agent', os: 'windows', status: 'up', latest: null } as const;
const check: Check = { id: '78f57030-0c19-4238-9640-bace527e8917', label: 'Public service',
  target: { kind: 'tcp', host: 'status.company.net', port: 443 }, intervalSeconds: 60, timeoutSeconds: 4,
  enabled: true, revision: 1, status: 'partial', recipients: [first, second], canManage: false };

const list = (data: unknown[]) => ({ data, meta: { page: 1, pageSize: 20, total: data.length } });

async function renderChecks(route: string) {
  const api = vi.fn(({ method, path }: ApiCall) => {
    if (method !== 'GET') return new Response(null, { status: 405 });
    if (path === 'authorization/permissions') return { data: { unrestricted: false,
      permissions: [{ resource: { type: 'composite', id: 'infraBook.servers' }, actions: ['view'] }] } };
    if (path === `agentChecks/${check.id}`) return { data: check };
    if (path === `agentChecks/${check.id}/agents/${first.id}/history`) return list([
      { id: '4ba19f6e-8bec-4a64-afa0-2161ed760fe1', revision: 1, receivedAt: '2026-12-01T12:00:00.000Z', status: 'down',
        outcome: 'unreachable', durationMs: 127, httpStatus: null },
    ]);
    if (path === 'agentChecks') return list([check]);
    return new Response(null, { status: 404 });
  });
  await renderWithApp(<AuthenticationProvider><Routes>
    <Route path='/agents/checks' element={<AgentChecksPage />}><Route path=':checkId' element={<AgentCheckDetail />} /></Route>
  </Routes></AuthenticationProvider>, {
    route, namespace: 't-one', namespaces: { 't-one': enUS }, fetch: answerApi(api), services: (app) => {
      app.container.instance(authenticationClientToken, { getSession: async () => ({ data: null }) });
      app.container.singleton(authorizationClientToken, (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
    },
  });
  return api;
}

test('shows partial health and per-Agent latency without exposing management to a viewer', async () => {
  const api = await renderChecks(`/agents/checks/${check.id}`);
  const details = within(await screen.findByRole('dialog', { name: 'Public service' }));
  expect(details.getByText('Partial')).toBeInTheDocument();
  expect(details.getAllByText('First Agent').length).toBeGreaterThan(0);
  expect(details.getByText('Second Agent')).toBeInTheDocument();
  expect(await details.findByText('127 ms')).toBeInTheDocument();
  expect(details.getByText('Could not connect or timed out')).toBeInTheDocument();
  expect(api).not.toHaveBeenCalledWith(expect.objectContaining({ path: 'agentChecks/targets' }));
  expect(screen.queryByRole('button', { name: 'New check' })).not.toBeInTheDocument();
});
