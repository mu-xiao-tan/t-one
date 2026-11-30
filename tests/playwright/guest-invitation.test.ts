import { expect, test } from '@playwright/test';

const entry = process.env.APP_URL;
const app = entry ? new URL(`${entry.replace(/\/+$/, '')}/`) : undefined;

test('a guest opening an unknown invitation sees the Users rejection', async ({
  page,
}) => {
  test.skip(!app, 'Set APP_URL to a disposable local application.');
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(app?.hostname);
  const link = new URL('invite/invalid-invitation-fixture', app);
  const lookup = new URL('api/users/invitations/lookup', app).href;

  const [response] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.url() === lookup && response.request().method() === 'POST',
    ),
    page.goto(link.href),
  ]);

  expect(response.status()).toBe(400);
  expect(await response.json()).toMatchObject({
    error: { reason: 'INVITATION_NOT_FOUND' },
  });
  await expect(page).toHaveURL(link.href);
  await expect(
    page.getByRole('heading', { name: /^(Accept the invitation|接受邀请)$/ }),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText(
    /^(This invitation link is not valid\.|邀请链接无效。)$/,
  );
  await expect(
    page.getByRole('button', {
      name: /^(Create account and join|创建账号并加入)$/,
    }),
  ).toHaveCount(0);
});
