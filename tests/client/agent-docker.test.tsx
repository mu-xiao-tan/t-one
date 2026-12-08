import { apiClientToken, toasterToken } from '@nocobase/app-client';
import { AuthenticationProvider, authenticationClientToken } from '@nocobase/app-plugin-authentication/client';
import { AuthorizationClient, authorizationClientToken } from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { expect, it, vi } from 'vitest';
import { announceDataChange } from '#hooks/use-data-changes';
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
const candidateImage = `docker.io/library/redis@sha256:${'e'.repeat(64)}`;
const secondRow = { ...row, target: 'f'.repeat(64), containerId: '9'.repeat(64), remoteDigest: `sha256:${'e'.repeat(64)}`,
  name: 'demo-cache-1', service: 'cache', image: 'redis:stable', candidateImage };

async function renderDocker(view: DockerInventoryView, { nextView = view, batchFailure = false }: {
  nextView?: DockerInventoryView; batchFailure?: boolean;
} = {}) {
  const submitted: { json: unknown; operation: string | null }[] = [];
  const batchSubmitted: typeof submitted = [];
  const notify = vi.fn();
  const refresh = vi.fn();
  const history = vi.fn();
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
        if (request.method === 'POST' && url.pathname.endsWith(`/${path}/confirmUpdates`)) {
          return request.json().then((json: unknown) => {
            batchSubmitted.push({ json, operation: request.headers.get('idempotency-key') });
            if (batchFailure && batchSubmitted.length === 1) return new Response(null, { status: 503 });
            return Response.json({ data: { ids: ['2232c14b-e308-47a9-904b-452949a882b3', 'de888897-c466-4363-8f45-b6375e847469'] } });
          });
        }
        return answerApi(({ method, path: endpoint }) => {
          if (method !== 'GET') return new Response(null, { status: 404 });
          if (endpoint === 'authorization/permissions') return { data: { unrestricted: false, permissions: [
            { resource: { type: 'page', id: 'infraBook.servers' }, actions: ['access'] },
            { resource: { type: 'composite', id: 'infraBook.servers' }, actions: ['view'] },
          ] } };
          if (url.pathname.endsWith('/hostAgents/boundServers')) return { data: [{ id: server, name: 'Docker host', os: 'linux' }] };
          if (url.pathname.endsWith(`/${path}`)) {
            refresh();
            return { data: refresh.mock.calls.length === 1 ? view : nextView };
          }
          if (url.pathname.endsWith(`/${path}/executions`)) {
            history();
            return { data: [], meta: { total: 0 } };
          }
          return new Response(null, { status: 404 });
        })(request);
      },
      services: (app) => {
        app.container.instance(toasterToken, { show: notify.mockReturnValue('docker-test-toast'), close: vi.fn() });
        app.container.instance(authenticationClientToken, { getSession: async () => ({ data: { user: { id: 'docker-reviewer' }, session: { id: 'docker-session' } } }) });
        app.container.singleton(authorizationClientToken, (resolver) => new AuthorizationClient(resolver.resolve(apiClientToken)));
      },
    },
  );
  return { submitted, batchSubmitted, notify, history, refresh };
}

it('renders inventory and a digest difference for read-only users without controls to change the host', async () => {
  await renderDocker({ availability: 'available', observedAt, containers: [row], canUpdate: false, stale: false, truncated: false });
  expect(await screen.findByText('demo-web-1')).toBeVisible();
  expect(screen.getByText('Healthy')).toBeVisible();
  expect(screen.getByText(digest)).toBeVisible();
  expect(screen.getByText('Automatic updates off')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Update', exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Update all candidates' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Update window' })).not.toBeInTheDocument();
});

it('shows a detected update and its check time without offering a swap for an unmanaged container', async () => {
  await renderDocker({ availability: 'available', observedAt, canUpdate: true, stale: false, truncated: false, containers: [
    { ...row, eligibility: 'unmanaged', imageCheck: { status: 'different', checkedAt: observedAt } },
  ] });
  expect(await screen.findByText('Update detected')).toBeVisible();
  expect(screen.getByText('Last checked:')).toBeVisible();
  expect(screen.getByText(digest)).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Update', exact: true })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Update window' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Update all candidates' })).not.toBeInTheDocument();
});

it('never sends a manual job before the operator confirms the exact digest', async () => {
  const user = userEvent.setup();
  const { submitted } = await renderDocker({ availability: 'available', observedAt, containers: [row], canUpdate: true, stale: false, truncated: false });
  await user.click(await screen.findByRole('button', { name: 'Update', exact: true }));
  const review = within(await screen.findByRole('dialog', { name: 'Update demo-web-1?' }));
  expect(review.getByText(digest)).toBeVisible();
  expect(submitted).toEqual([]);
  await user.click(review.getByRole('button', { name: 'Confirm update' }));
  await waitFor(() => expect(submitted).toEqual([{ json: { containerId, sourceId, digest }, operation: expect.stringMatching(/^\d{13}\.[0-9a-f-]{36}$/u) }]));
});

it('reviews only visible eligible candidates, submits them together, and refreshes history without claiming updates applied', async () => {
  const user = userEvent.setup();
  const ignored = { ...row, target: '8'.repeat(64), name: 'demo-db-1', eligibility: 'upToDate' as const };
  const { submitted, batchSubmitted, notify, history } = await renderDocker({
    availability: 'available', observedAt, containers: [row, secondRow, ignored], canUpdate: true, stale: false, truncated: false,
  });
  expect(await screen.findByText(candidateImage)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Update all candidates' }));
  const dialog = within(await screen.findByRole('alertdialog', { name: 'Update all candidates on this server?' }));
  expect(dialog.getByText(row.name)).toBeVisible();
  expect(dialog.getByText(row.image)).toBeVisible();
  expect(dialog.getByText(digest)).toBeVisible();
  expect(dialog.getByText(secondRow.name)).toBeVisible();
  expect(dialog.getByText(candidateImage)).toBeVisible();
  expect(dialog.getByText(secondRow.remoteDigest)).toBeVisible();
  expect(dialog.queryByText(ignored.name)).not.toBeInTheDocument();
  expect(batchSubmitted).toEqual([]);
  const historyReads = history.mock.calls.length;
  await user.click(dialog.getByRole('button', { name: 'Confirm update' }));
  await waitFor(() => expect(notify).toHaveBeenCalledWith({ type: 'success', title: '2 updates submitted. Check Docker update history for outcomes.' }));
  expect(batchSubmitted).toEqual([{ json: { targets: [{ target, containerId, sourceId, digest },
    { target: secondRow.target, containerId: secondRow.containerId, sourceId, digest: secondRow.remoteDigest }] },
  operation: expect.stringMatching(/^\d{13}\.[0-9a-f-]{36}$/u) }]);
  expect(submitted).toEqual([]);
  await waitFor(() => expect(history.mock.calls.length).toBeGreaterThan(historyReads));
});

it('keeps the reviewed batch and idempotency key after an uncertain result even if the inventory changes', async () => {
  const user = userEvent.setup();
  const view: DockerInventoryView = { availability: 'available', observedAt, containers: [row, secondRow], canUpdate: true, stale: false, truncated: false };
  const changedName = 'demo-cache-recreated';
  const { batchSubmitted, notify, refresh } = await renderDocker(view, {
    batchFailure: true, nextView: { ...view, containers: [{ ...secondRow, name: changedName, eligibility: 'upToDate' }] },
  });
  await user.click(await screen.findByRole('button', { name: 'Update all candidates' }));
  const dialog = () => within(screen.getByRole('alertdialog', { name: 'Update all candidates on this server?' }));
  await user.click(dialog().getByRole('button', { name: 'Confirm update' }));
  expect(await dialog().findByRole('button', { name: 'Retry original request' })).toBeEnabled();
  expect(batchSubmitted).toHaveLength(1);
  expect(notify).not.toHaveBeenCalled();
  await act(async () => announceDataChange({ scopes: [path] }));
  await waitFor(() => expect(refresh.mock.calls.length).toBeGreaterThanOrEqual(2));
  expect(dialog().getByText(candidateImage)).toBeVisible();
  expect(dialog().getByText(digest)).toBeVisible();
  await user.click(dialog().getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(await screen.findByText(changedName)).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Retry original request' }));
  expect(dialog().getByText(candidateImage)).toBeVisible();
  await user.click(dialog().getByRole('button', { name: 'Retry original request' }));
  await waitFor(() => expect(notify).toHaveBeenCalledOnce());
  expect(batchSubmitted).toEqual([batchSubmitted[0], batchSubmitted[0]]);
});
