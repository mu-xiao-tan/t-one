/// <reference lib="dom" />
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const entry = process.env.APP_URL;
const adminName = process.env.STARTER_TEST_ADMIN_USERNAME;
const adminPassword = process.env.STARTER_TEST_ADMIN_PASSWORD;
const app = entry ? new URL(`${entry.replace(/\/+$/, '')}/`) : undefined;
const applicationSettings = { name: 'Application settings', exact: true };
const platformPages = [
  { name: 'Authentication', path: 'settings/authentication' },
  { name: 'Notifications', path: 'settings/notifications' },
  { name: 'Data backup', path: 'settings/data-backup' },
] as const;

test.skip(
  !adminName || !adminPassword || !app,
  'Set APP_URL and the disposable administrator credentials.',
);

function url(path: string): string {
  return new URL(path, app).href;
}

async function signIn(page: Page, username: string, password: string) {
  await page.goto(url('login'));
  await page.getByLabel('Username or email').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Open account menu' }),
  ).toBeVisible();
}

async function openApplicationSettings(page: Page) {
  await page
    .getByTestId('header-actions')
    .getByRole('link', applicationSettings)
    .click();
  await expect(page).toHaveURL(url('settings/users'));
  await expect(
    page.getByRole('heading', { name: 'Users', exact: true }),
  ).toBeVisible();
  return page.getByRole('navigation', { name: 'Settings navigation' });
}

test('hides technical settings from the menu and protects their direct routes', async ({
  browser,
  page,
}) => {
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(app?.hostname);
  const suffix = randomBytes(5).toString('hex');
  const role = `settings-delegate-${suffix}`;
  const email = `${role}@example.test`;
  const password = randomBytes(18).toString('base64url');
  await signIn(page, adminName!, adminPassword!);

  const rootMenu = await openApplicationSettings(page);
  await expect(
    rootMenu.getByText('Platform settings', { exact: true }),
  ).toBeVisible();
  await expect(
    rootMenu.getByRole('link', { name: 'Data backup', exact: true }),
  ).toBeVisible();
  await expect(
    rootMenu.getByRole('link', {
      name: /workflow management|scheduled tasks|authentication|notifications/i,
    }),
  ).toHaveCount(0);
  for (const { name, path } of platformPages) {
    await page.goto(url(path));
    await expect(page).toHaveURL(url(path));
    await expect(
      page.getByRole('heading', { name, exact: true }),
    ).toBeVisible();
  }
  await expect(
    rootMenu.getByRole('link', { name: /plugins|database explorer/i }),
  ).toHaveCount(0);
  await page.goto(url('settings/users'));
  const background = page.url();
  await page.getByRole('button', { name: 'Open account menu' }).click();
  await page.getByRole('menuitem', { name: 'Personal settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Personal settings' });
  await expect(dialog.getByLabel('Display name')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe(new URL(background).pathname);
  const bounds = await dialog.boundingBox();
  expect(bounds?.x).toBeGreaterThan(0);
  expect(bounds?.y).toBeGreaterThan(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(background);

  const permissionSet = await page.request.post(
    url('api/authorization/permissionSets'),
    {
      headers: {
        Origin: app!.origin,
        'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
      },
      data: {
        key: role,
        title: 'Delegated settings reader',
        grants: [
          { resource: { type: 'user', id: '*' }, actions: [{ action: 'read' }] },
          ...[
            'authentication.settings',
            'notification',
            'infraBook.inventoryReminders',
            'scheduler.schedules',
          ].map((id) => ({
            resource: { type: 'settings', id },
            actions: [{ action: 'read' }],
          })),
        ],
      },
    },
  );
  expect(permissionSet.status(), 'create the delegated permission set').toBe(
    201,
  );
  const account = await page.request.post(url('api/users'), {
    headers: {
      Origin: app!.origin,
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    data: {
      email,
      name: 'Settings delegate',
      password,
      roleScopes: { app: [role] },
    },
  });
  expect(account.status(), 'create the delegated account').toBe(201);

  const context = await browser.newContext();
  try {
    const delegate = await context.newPage();
    await signIn(delegate, email, password);
    const delegatedMenu = await openApplicationSettings(delegate);
    await expect(
      delegatedMenu.getByText('Platform settings', { exact: true }),
    ).toHaveCount(0);
    await expect(
      delegatedMenu.locator('a[href$="/settings/inventory-reminders"]'),
    ).toBeVisible();
    await expect(
      delegatedMenu.locator('a[href$="/settings/automation/schedules"]'),
    ).toHaveCount(0);
    for (const { name } of platformPages) {
      await expect(
        delegatedMenu.getByRole('link', { name, exact: true }),
      ).toHaveCount(0);
    }
    for (const { path } of platformPages) {
      await delegate.goto(url(path));
      await expect(delegate).toHaveURL(url(path));
      await expect(
        delegate.getByRole('heading', { name: 'Access denied', exact: true }),
      ).toBeVisible();
    }
    await delegate.goto(url('me/notifications'));
    await expect(
      delegate.getByRole('heading', { name: 'Notifications', exact: true }),
    ).toBeVisible();
  } finally {
    await context.close();
  }
});
