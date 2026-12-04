import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';

const entry = process.env.APP_URL;
const username = process.env.INVENTORY_REMINDERS_TEST_ADMIN_USERNAME;
const password = process.env.INVENTORY_REMINDERS_TEST_ADMIN_PASSWORD;
const app = entry ? new URL(`${entry.replace(/\/+$/, '')}/`) : undefined;

test.skip(
  !app || !username || !password,
  'Set APP_URL and disposable reminder test credentials.',
);

test('edits, validates, and persists separate server and domain reminder rows on a phone', async ({
  page,
}) => {
  // 此用例覆盖提醒配置且不启用发送，只能运行在隔离的本机实例。
  expect(app?.hostname).toBe('127.0.0.1');
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto(new URL('login', app).href);
  await page.getByLabel('Username or email').fill(username!);
  await page.getByLabel('Password', { exact: true }).fill(password!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Open account menu' }),
  ).toBeVisible();
  const policyUrl = new URL('api/inventoryReminders/policy', app).href;
  const existing = await page.request.get(policyUrl);
  expect(existing.ok()).toBe(true);
  const {
    data: { revision },
  } = (await existing.json()) as { data: { revision: string | null } };
  const defaults = [-30, -3, 0, 3].map((offsetDays) => ({
    offsetDays,
    time: '09:00',
    channels: ['inbox'],
  }));
  const initialized = await page.request.put(policyUrl, {
    headers: { Origin: app!.origin },
    data: {
      enabled: false,
      revision,
      timezone: 'Asia/Shanghai',
      rules: { servers: defaults, domains: defaults },
      receivers: [],
    },
  });
  expect(initialized.ok()).toBe(true);
  const recipientName = `Reminder QA ${randomUUID().slice(0, 8)}`;
  const recipient = await page.request.post(new URL('api/users', app).href, {
    headers: { Origin: app!.origin, 'Idempotency-Key': `${Date.now()}.${randomUUID()}` },
    data: { username: recipientName.replaceAll(' ', ''), name: recipientName,
      email: `${recipientName.replaceAll(' ', '')}@example.test`, password: randomUUID(),
      roleScopes: { app: ['inventory-reader'] } },
  });
  expect(recipient.status()).toBe(201);
  await page.goto(new URL('settings/inventory-reminders', app).href);

  const servers = page.getByRole('tab', { name: 'Servers', exact: true });
  const domains = page.getByRole('tab', { name: 'Primary domains' });
  const save = page.getByRole('button', { name: 'Save policy' });
  const row = (n: number) =>
    page.getByRole('group', { name: `Rule ${n}`, exact: true });
  const time = (n: number) => row(n).getByLabel('Local time');
  await expect(servers).toHaveAttribute('aria-selected', 'true');
  await expect(
    page.getByRole('switch', { name: 'Enable expiry reminders' }),
  ).not.toBeChecked();
  const staff = page.getByRole('region', { name: 'Additional recipients' });
  await expect(staff.getByText(/No additional recipients/)).toBeVisible();
  await expect(staff.getByText(recipientName)).toHaveCount(0);
  await staff.getByRole('button', { name: 'Add recipients' }).click();
  const picker = page.getByRole('dialog', { name: 'Add recipients' });
  await picker.getByRole('textbox', { name: 'Search eligible staff' }).fill(recipientName);
  await picker.getByRole('button', { name: 'Search', exact: true }).click();
  await picker.getByRole('button', { name: `Add ${recipientName}`, exact: true }).click();
  await expect(picker.getByRole('button', { name: `Add ${recipientName}` })).toHaveCount(0);
  await picker.getByRole('button', { name: 'Done' }).click();
  await expect(staff.getByText(recipientName)).toBeVisible();
  await time(1).fill('14:30');
  await domains.click();
  await expect(time(1)).toHaveValue('09:00');
  await page.getByRole('button', { name: 'Add rule' }).click();
  const days = row(5).getByRole('spinbutton', { name: 'Days' });
  const inbox = row(5).getByRole('checkbox', { name: 'Inbox' });
  await expect(row(5).getByRole('checkbox', { name: 'Email' })).toBeDisabled();
  await days.fill('12');
  await time(5).fill('16:45');
  await inbox.uncheck();
  await servers.click();
  await expect(time(1)).toHaveValue('14:30');
  await save.click();
  await expect(domains).toHaveAttribute('aria-selected', 'true');
  await expect(row(5).getByText('Select Inbox, Email, or both.')).toBeVisible();
  await inbox.check();
  await row(4).getByRole('button', { name: 'Remove rule 4' }).click();
  const saved = page.waitForResponse(
    (response) =>
      response.request().method() === 'PUT' &&
      response.url().endsWith('/inventoryReminders/policy'),
  );
  await save.click();
  expect((await saved).status()).toBe(200);
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(time(1)).toHaveValue('14:30');
  await expect(staff.getByText(recipientName)).toBeVisible();
  await domains.click();
  await expect(row(1).getByRole('spinbutton', { name: 'Days' })).toHaveValue(
    '30',
  );
  await expect(row(2).getByRole('spinbutton', { name: 'Days' })).toHaveValue(
    '12',
  );
  await expect(time(2)).toHaveValue('16:45');
  await expect(row(5)).toHaveCount(0);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  const log = page.getByRole('link', { name: 'Open system notification delivery log' });
  await expect(log).toHaveCount(0);
  await page.getByRole('tab', { name: 'Delivery history' }).click();
  await expect(page).toHaveURL(/\/settings\/inventory-reminders\/history$/u);
  await expect(save).toHaveCount(0);
  await expect(log).not.toBeVisible();
  await page.getByRole('button', { name: 'Scan now', exact: true }).click();
  const scan = page.getByRole('dialog', { name: 'Scan expiry reminders now?' });
  await scan.getByRole('button', { name: 'Scan now', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Reminders are turned off. No new summaries were planned.');
  await page.getByRole('combobox', { name: 'Resource type' }).click();
  await page.getByRole('option', { name: 'Primary domains', exact: true }).click();
  await expect(page.getByText('No reminder summaries match these filters.')).toBeVisible();
  await page.getByText('Administrator diagnostics', { exact: true }).click();
  await log.click();
  await expect(page.getByRole('tab', { name: 'Delivery log' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('opens the resource and expiry details inside a delivered inbox message', async ({ page }) => {
  // 只在隔离实例创建资源并启用站内信，不发送邮件。
  expect(app?.hostname).toBe('127.0.0.1');
  await page.goto(new URL('login', app).href);
  await page.getByLabel('Username or email').fill(username!);
  await page.getByLabel('Password', { exact: true }).fill(password!);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Open account menu' })).toBeVisible();
  const session = await page.request.get(new URL('api/auth/get-session', app).href);
  expect(session.ok()).toBe(true);
  const { user } = (await session.json()) as { user: { id: string } };
  const label = `${randomUUID().slice(0, 8)}.reminder.example.test`;
  const nextCheck = new Date(Date.now() + 60_000);
  const expiry = new Date(nextCheck.valueOf() + 17 * 86_400_000).toISOString().slice(0, 10);
  const created = await page.request.post(new URL('api/inventory/domains', app).href, {
    headers: { Origin: app!.origin, 'Idempotency-Key': `${Date.now()}.${randomUUID()}` },
    data: { values: { domain: label, expiresAt: expiry, remind: true, assignee: user.id } },
  });
  expect(created.status()).toBe(201);
  const { data: { id } } = (await created.json()) as { data: { id: string } };
  const policyUrl = new URL('api/inventoryReminders/policy', app).href;
  const { data: policy } = (await (await page.request.get(policyUrl)).json()) as { data: { revision: string | null } };
  const rule = { offsetDays: -17, time: nextCheck.toISOString().slice(11, 16), channels: ['inbox'] };
  const change = await page.request.put(policyUrl, {
    headers: { Origin: app!.origin },
    data: { revision: policy.revision, enabled: true, timezone: 'UTC', rules: { servers: [], domains: [rule] }, receivers: [] },
  });
  expect(change.ok()).toBe(true);
  const { data: { revision } } = (await change.json()) as { data: { revision: string } };
  try {
    const messagesUrl = new URL('api/notificationInApp/messages', app).href;
    let messageId: string | undefined;
    await expect.poll(async () => {
      const response = await page.request.get(messagesUrl);
      const { data } = (await response.json()) as { data: { id: string; kind?: string; sourceId?: string }[] };
      for (const item of data) {
        if (item.kind !== 'infraBook.inventoryExpiry' || !item.sourceId) continue;
        const digest = await page.request.get(new URL(`api/inventoryReminders/digests/${item.sourceId}`, app).href);
        if (digest.ok() && JSON.stringify(await digest.json()).includes(label)) {
          messageId = item.id;
          return true;
        }
      }
      return false;
    }, { timeout: 85_000, intervals: [1_000, 3_000] }).toBe(true);
    await page.goto(new URL('settings/inventory-reminders/history', app).href);
    await page.getByRole('combobox', { name: 'Resource type' }).click();
    await page.getByRole('option', { name: 'Primary domains', exact: true }).click();
    await page.getByRole('button', { name: 'Resource', exact: true }).click();
    const picker = page.getByRole('dialog', { name: 'Choose resource' });
    const resourceSearch = picker.getByRole('searchbox', { name: 'Search by resource name' });
    await resourceSearch.fill(label);
    await resourceSearch.press('Enter');
    await picker.getByRole('button', { name: `Select ${label}`, exact: true }).click();
    await page.getByRole('combobox', { name: 'Delivery status' }).click();
    await page.getByRole('option', { name: 'Accepted', exact: true }).click();
    await page.getByRole('button', { name: /Actions for summary/ }).click();
    await page.getByRole('menuitem', { name: 'View summary' }).click();
    const historyDetail = page.getByRole('dialog', { name: 'Reminder summary' });
    await expect(historyDetail.getByRole('link', { name: label })).toBeVisible();
    await expect(historyDetail.getByRole('link', { name: 'Inspect in system delivery log' })).toHaveAttribute('href', /delivery=.+/u);
    await expect(historyDetail.getByRole('button', { name: 'Retry delivery' })).toHaveCount(0);

    await page.goto(new URL('inbox', app).href);
    await page.locator(`[data-inbox-item="${messageId}"]`).getByRole('button', { name: /^Expiry reminder summary/ }).click();
    const details = page.getByRole('article', { name: 'Expiry reminder summary' });
    await expect(details.getByText(/\d+ resources? in this reminder\./u)).toBeVisible();
    await expect(details.getByRole('link', { name: label })).toHaveAttribute('href', new URL(`domains/${id}`, app).pathname);
    await expect(details.getByText('17 days before expiry')).toBeVisible();
    const formatted = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(new Date(expiry));
    await expect(details.getByText(`Expires: ${formatted}`)).toBeVisible();
    await expect(page).toHaveURL(/\/inbox(?:\?|$)/u);
  } finally {
    await page.request.put(policyUrl, {
      headers: { Origin: app!.origin },
      data: { revision, enabled: false, timezone: 'UTC', rules: { servers: [], domains: [rule] }, receivers: [] },
    });
  }
});
