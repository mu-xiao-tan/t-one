import { apiClientToken } from '@nocobase/app-client';
import {
  AuthorizationClient,
  authorizationClientToken,
} from '@nocobase/app-plugin-authorization/client';
import { answerApi, renderWithApp } from '@nocobase/app-testing/client';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';

import packageMetadata from '../../package.json' with { type: 'json' };
import enUS from '../../client/locales/en-US.js';
import HomePage from '../../client/pages/home/index.js';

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
