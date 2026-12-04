import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Route, Routes } from 'react-router';
import { expect, it } from 'vitest';
import enUS from '../../client/locales/en-US.js';
import { ServerMaintenance } from '../../client/pages/inventory/maintenance.js';

const id = '59738176-962c-436b-b156-5c1d67193988';
const performedAt = '2026-11-14';
const registeredAt = '2026-11-16T10:25:30.000Z';
const current = {
  id: 'current', performedAt, registeredAt, result: 'uncertain',
  registrar: { name: 'Maintenance operator' }, summary: 'Intermittent reboot', notes: null,
};
const legacy = {
  id: 'legacy', performedAt, registeredAt: null, result: null,
  registrar: null, summary: 'Historical service check', notes: 'The original notes.',
};

it('pages through maintenance history and distinguishes unrecorded fields from an uncertain result', async () => {
  const pages: string[] = [];
  await renderWithApp(
    <Routes>
      <Route path='/servers/:id' element={<ServerMaintenance id={id} canViewMaintenance canEdit={false} />} />
    </Routes>,
    {
      route: `/servers/${id}`,
      namespace: 't-one',
      namespaces: { 't-one': enUS },
      fetch: answerApi(({ method, path, query }) => {
        if (method !== 'GET' || path !== `inventory/servers/${id}/maintenance` || query?.pageSize !== '10') {
          return new Response(null, { status: 404 });
        }
        pages.push(String(query.page));
        return {
          data: query.page === '1' ? [current, ...Array.from({ length: 9 }, (_, index) => ({ ...current, id: `entry-${index}`, summary: `Record ${index}` }))] : [legacy],
          meta: { total: 11 },
        };
      }),
    },
  );

  const history = within(screen.getByRole('region', { name: 'Manual maintenance' }));
  const user = userEvent.setup();
  await history.findByText(current.summary);
  const currentEntry = within(history.getAllByRole('listitem')[0]);
  expect(currentEntry.getByText('Uncertain')).toBeVisible();
  expect(currentEntry.getByText('Maintenance operator')).toBeVisible();
  expect(currentEntry.getByText('Date performed').nextElementSibling?.firstElementChild).toHaveAttribute('datetime', performedAt);
  expect(currentEntry.getByText('Recorded at').nextElementSibling?.firstElementChild).toHaveAttribute('datetime', registeredAt);
  expect(history.queryByRole('link', { name: 'Record maintenance' })).not.toBeInTheDocument();
  expect(history.getByRole('button', { name: 'Go to previous page' })).toBeDisabled();

  await user.click(history.getByRole('button', { name: 'Go to next page' }));
  expect(await history.findByText('Historical service check')).toBeVisible();
  expect(history.getByText('The original notes.')).toBeVisible();
  expect(history.getByText('Result not recorded')).toBeVisible();
  expect(history.getAllByText('Not recorded')).toHaveLength(2);
  expect(history.queryByText('Uncertain')).not.toBeInTheDocument();
  expect(history.getByText('Page 2 of 2')).toBeVisible();
  expect(history.getByRole('button', { name: 'Go to next page' })).toBeDisabled();

  await user.click(history.getByRole('button', { name: 'Go to previous page' }));
  expect(await history.findByText('Page 1 of 2')).toBeVisible();
  expect(pages).toEqual(['1', '2', '1']);
});

it('does not request maintenance without permission to read server notes', async () => {
  const requests: string[] = [];
  await renderWithApp(<ServerMaintenance id={id} canViewMaintenance={false} canEdit />, {
    namespace: 't-one',
    namespaces: { 't-one': enUS },
    fetch: answerApi(({ path }) => {
      requests.push(path);
      return new Response(null, { status: 403 });
    }),
  });
  expect(screen.queryByRole('region', { name: 'Manual maintenance' })).not.toBeInTheDocument();
  expect(requests).toEqual([]);
});
