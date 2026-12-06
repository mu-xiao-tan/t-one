import { apiClientToken } from '@nocobase/app-client';
import { AuthenticationProvider, authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import { AuthorizationClient, authorizationClientToken } from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import AgentDockerPage from '../../client/pages/agent-docker/index.js';
import type { DockerInventoryView } from '../../server/routes/agent-docker-schemas.js';

const server = 'eb8bc74b-eab1-4365-a3a1-dfc25f970923';
const sourceId = `sha256:${'a'.repeat(64)}`;
const digest = `sha256:${'b'.repeat(64)}`;
const target = 'c'.repeat(64);
const containerId = 'd'.repeat(64);
const observedAt = '2026-12-02T12:00:00.000Z';
const path = `agentDocker/${server}`;
const row: DockerInventoryView['containers'][number] = { target, containerId, sourceId, remoteDigest: digest, installedDigest: null,
  project: 'demo', service: 'web', name: 'demo-web-1', image: 'nginx:stable', status: 'running', health: 'healthy', eligibility: 'eligible', window: null };

async function renderDocker(view: DockerInventoryView) {
  const submitted: { json: unknown; operation: string | null }[] = [];
  await renderWithApp(
    <AuthenticationProvider><Routes><Route path='/agents/docker' element={<AgentDockerPage />} /></Routes></AuthenticationProvider>,
    {
      route: '/agents/docker', namespace: 't-one', locale: 'en-US', namespaces: { 't-one': { 'en-US': async () => ({ default: enUS }) } },
      fetch: (request) => {
        const url = new URL(request.url);
        if (request.method === 'POST' && url.pathname.endsWith(`/${path}/${target}/confirmUpdate`)) {
          return request.json().then((json: unknown) => {
            submitted.push({ json, operation: request.headers.get('idempotency-key') });
            return Response.json({ data: { id: '2232c14b-e308-47a9-904b-452949a882b3' } });
          });
        }
        return answerApi(({ method, path: endpoint }) => {
          if (method !== 'GET') return new Response(null, { status: 404 });
          if (endpoint === 'authorization/permissions') return { data: { unrestricted: false, permissions: [
            { resource: { type: 'page', id: 'infraBook.servers' }, actions: ['access'] },
            { resource: { type: 'composite', id: 'infraBook.servers' }, actions: ['view'] },
          ] } };
          if (url.pathname.endsWith('/hostAgents/boundServers')) return { data: [{ id: server, name: 'Docker host', os: 'linux' }] };
          if (url.pathname.endsWith(`/${path}`)) return { data: view };
          if (url.pathname.endsWith(`/${path}/executions`)) return { data: [], meta: { total: 0 } };
          return new Response(null, { status: 404 });
        })(request);
      },
      services: (app) => {
        app.container.instance(authenticationClientToken, { getSession: async () => ({ data: { user: { id: 'docker-reviewer' }, session: { id: 'docker-session' } } }) });
        app.container.singleton(authorizationClientToken, (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
      },
    },
  );
  return submitted;
}

it('renders inventory and a digest difference for read-only users without controls to change the host', async () => {
  await renderDocker({ availability: 'available', observedAt, containers: [row], canUpdate: false, stale: false, truncated: false });
  expect(await screen.findByText('demo-web-1')).toBeVisible();
  expect(screen.getByText('Healthy')).toBeVisible();
  expect(screen.getByText(digest)).toBeVisible();
  expect(screen.getByText('Automatic updates off')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Review update' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Update window' })).not.toBeInTheDocument();
});

it('never sends a manual job before the operator confirms the exact digest', async () => {
  const user = userEvent.setup();
  const submitted = await renderDocker({ availability: 'available', observedAt, containers: [row], canUpdate: true, stale: false, truncated: false });
  await user.click(await screen.findByRole('button', { name: 'Review update' }));
  const review = within(await screen.findByRole('dialog', { name: 'Update demo-web-1?' }));
  expect(review.getByText(digest)).toBeVisible();
  expect(submitted).toEqual([]);
  await user.click(review.getByRole('button', { name: 'Confirm update' }));
  await waitFor(() => expect(submitted).toEqual([{ json: { containerId, sourceId, digest }, operation: expect.stringMatching(/^\d{13}\.[0-9a-f-]{36}$/u) }]));
});
