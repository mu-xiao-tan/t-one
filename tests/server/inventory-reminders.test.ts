import { randomUUID } from 'node:crypto';
import { authenticationToken } from '@nocobase/app-plugin-authentication';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { createAppTest } from '@nocobase/app-testing/server';
import { expect, vi } from 'vitest';
import { z } from 'zod';
import { inventoryRemindersToken } from '../../server/providers/inventory-reminders.js';
import { createStandaloneServer } from '../../server/standalone.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  scope: 'test',
  connections: ['main'],
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-inventory-reminders-recipients-inbox' },
    mailers: { inventory: { provider: 'resend', apiKey: 're_test_only', from: 'inventory@example.test' } },
    notification: { channels: { 'system-email': { provider: 'email', mailer: 'inventory' } } },
  },
});

function json(body: unknown, method = 'POST') {
  return {
    method,
    headers: {
      origin: 'http://localhost',
      'content-type': 'application/json',
      'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
    },
    body: JSON.stringify(body),
  };
}

test('sends one durable expiry reminder only to the authorized assignee', async ({ app, testApp, request }) => {
  const settings = '/inventoryReminders/policy';
  expect((await request(settings)).status).toBe(401);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  async function account(name: string, role: string) {
    const password = randomUUID();
    const created = await admin.fetch('/users', json({
      username: name, name, email: `${name}@example.test`, password, roleScopes: { app: [role] },
    }));
    expect(created.status).toBe(201);
    return signIn(testApp, { username: name, password });
  }
  const assigned = await account('inventoryassigned', 'inventory-reader');
  const denied = await account('inventorydenied', 'member');
  expect((await assigned.fetch(settings)).status).toBe(403);
  const initial = await admin.fetch(settings);
  expect(await initial.json()).toMatchObject({ data: { enabled: false, revision: null } });
  const rules = {
    servers: [],
    domains: [-3, 0, 3].map((offsetDays) => ({ offsetDays, time: '09:00', channels: ['inbox'] })),
  };
  const configure = await admin.fetch(settings, json({
    enabled: true, rules, timezone: 'Asia/Shanghai', revision: null, receivers: [],
  }, 'PUT'));
  expect(configure.status).toBe(200);
  expect((await admin.fetch(settings, json({
    enabled: false, rules, timezone: 'Asia/Shanghai', revision: null,
  }, 'PUT'))).status).toBe(409);
  const unauthorized = await admin.fetch('/inventory/domains', json({ values: {
    domain: 'hidden.example.test', assignee: denied.user.id, expiresAt: '2030-02-08', enabled: true, remind: true,
  } }));
  expect(unauthorized.status).toBe(201);
  const created = await admin.fetch('/inventory/domains', json({ values: {
    domain: 'notice.example.test', assignee: assigned.user.id, expiresAt: '2030-02-08', enabled: true, remind: true,
  } }));
  expect(created.status).toBe(201);
  const { data: { id: domainId } } = z.object({ data: z.object({ id: z.string() }) }).parse(await created.json());

  const reminders = app.container.resolve(inventoryRemindersToken);
  const now = new Date('2030-02-05T01:00:00Z');
  await reminders.scan(now);
  await reminders.scan(now);
  const messages = '/notificationInApp/messages';
  const digest = await vi.waitFor(async () => {
    const inbox = await assigned.fetch(messages);
    expect(inbox.ok).toBe(true);
    const { data } = z.object({ data: z.array(z.object({ target: z.object({ path: z.string() }) })) }).parse(await inbox.json());
    expect(data).toHaveLength(1);
    const route = data[0].target.path;
    expect(route).toMatch(/^\/inventory-reminders\/[0-9a-f-]+$/u);
    return `/inventoryReminders/digests/${route.split('/').at(-1)}`;
  }, { timeout: 6_000 });
  expect(await (await denied.fetch(messages)).json()).toMatchObject({ data: [] });
  expect((await denied.fetch(digest)).status).toBe(404);
  expect(await (await assigned.fetch(digest)).json()).toMatchObject({ data: {
    items: [{ id: domainId, label: 'notice.example.test', expiresAt: '2030-02-08' }],
  } });
  const renewed = await admin.fetch(`/inventory/domains/${domainId}/renew`, json({ expectedExpiresAt: '2030-02-08', years: 1 }));
  expect(renewed.status).toBe(200);
  expect(await (await assigned.fetch(digest)).json()).toMatchObject({ data: { items: [] } });
});

test('applies each resource’s send time and channel, with private summaries and no duplicates', async ({ app, testApp }) => {
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);
  const auth = await app.container.resolve(authenticationToken).administrationContext();
  await auth.internalAdapter.updateUser(admin.user.id, { emailVerified: true });
  const preference = await admin.fetch('/notifications/preferences', json({
    items: [{ kind: 'infraBook.inventoryExpiryEmail', channelType: 'email', enabled: true }],
  }, 'PUT'));
  expect(preference.status).toBe(200);

  const policy = {
    enabled: true, timezone: 'Asia/Shanghai', revision: null,
    rules: {
      servers: [{ offsetDays: -2, time: '09:00', channels: ['inbox'] }, { offsetDays: -1, time: '18:00', channels: ['inbox'] }, { offsetDays: 0, time: '09:00', channels: ['inbox', 'email'] }],
      domains: [{ offsetDays: -1, time: '09:00', channels: ['email'] }],
    },
  };
  const policyPath = '/inventoryReminders/policy';
  expect((await admin.fetch(policyPath, json({ ...policy, rules: { ...policy.rules, domains: [...policy.rules.domains, ...policy.rules.domains] } }, 'PUT'))).status).toBe(400);
  expect((await admin.fetch(policyPath, json({ ...policy, rules: { ...policy.rules, domains: [{ ...policy.rules.domains[0], channels: [] }] } }, 'PUT'))).status).toBe(400);
  const configured = await admin.fetch(policyPath, json(policy, 'PUT'));
  expect(configured.status).toBe(200);
  expect(await (await admin.fetch(policyPath)).json()).toMatchObject({ data: { rules: policy.rules, emailAvailable: true } });

  const assigned = { assignee: admin.user.id, enabled: true, remind: true };
  // 邮件明细不能被站内摘要的每页 25 项截断。
  const domains = Array.from({ length: 26 }, (_, i) => `email-${String(i + 1).padStart(2, '0')}.example.test`);
  for (const [kind, values] of [
    ['servers', { ...assigned, name: 'Morning server', expiresAt: '2032-02-10' }],
    ['servers', { ...assigned, name: 'Shared server', expiresAt: '2032-02-08', managementUrl: 'https://console.example.test/private' }],
    ...domains.map((domain) => ['domains', { ...assigned, domain, expiresAt: '2032-02-09' }] as const),
  ] as const) {
    expect((await admin.fetch(`/inventory/${kind}`, json({ values }))).status).toBe(201);
  }

  const emails: { subject: string; text: string }[] = [];
  const originalFetch = globalThis.fetch;
  const transport = vi.spyOn(globalThis, 'fetch').mockImplementation((input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.origin !== 'https://api.resend.com') return originalFetch(input, options);
    emails.push(z.object({ subject: z.string(), text: z.string() }).parse(JSON.parse(String(options?.body))));
    return Promise.resolve(Response.json({ id: 'test-accepted' }));
  });
  try {
    const reminders = app.container.resolve(inventoryRemindersToken);
    const readInbox = async () => z.object({ data: z.array(z.object({ body: z.string(), target: z.object({ path: z.string() }) })) })
      .parse(await (await admin.fetch('/notificationInApp/messages')).json()).data;
    const digestPath = (route: string) => `/inventoryReminders/digests/${route.split('/').at(-1)}`;
    const scan = (time: string) => reminders.scan(new Date(`2032-02-08T${time}:00Z`));

    await scan('00:59');
    expect(await readInbox()).toEqual([]);
    expect(emails).toEqual([]);
    await scan('01:00');
    await scan('01:00');
    await vi.waitFor(async () => {
      expect(await readInbox()).toHaveLength(1);
      expect(emails).toHaveLength(1);
    }, { timeout: 6_000 });
    const [morning] = await readInbox();
    const morningPath = digestPath(morning.target.path);
    expect(morning.body).toMatch(/^2 resources in this reminder\./u);
    const morningData = await (await admin.fetch(morningPath)).json();
    expect(morningData.data.items).toEqual(expect.arrayContaining([expect.objectContaining({ label: 'Morning server', offsetDays: -2 }), expect.objectContaining({ label: 'Shared server', offsetDays: 0 })]));
    const emailUrl = new URL(emails[0].text.split('\n').at(-1)!);
    expect(emailUrl.origin).toBe('http://localhost');
    expect(emailUrl.search).toBe('?channel=email');
    expect(digestPath(emailUrl.pathname)).toBe(morningPath);
    expect(emails[0].subject).toBe('Expiry reminder: 27 resources');
    expect(emails[0].text).toContain('Servers (1)\n1. Shared server | Expires: Feb 8, 2032 | On the expiry date');
    expect(emails[0].text).toContain('Primary domains (26)');
    for (const [index, domain] of domains.entries()) {
      expect(emails[0].text.split('\n')).toContain(`${index + 1}. ${domain} | Expires: Feb 9, 2032 | 1 day before expiry`);
    }
    expect(emails[0].text).not.toContain('Morning server');
    expect(emails[0].text).not.toContain('console.example.test');
    const finalPage = await (await admin.fetch(`${morningPath}${emailUrl.search}&page=2`)).json();
    expect(finalPage).toMatchObject({ data: { hasMore: false } });
    expect(finalPage.data.items).toHaveLength(2);

    expect((await admin.fetch('/inventory/servers', json({ values: {
      ...assigned, name: 'Evening server', expiresAt: '2032-02-09',
    } }))).status).toBe(201);
    await scan('09:59');
    expect(await readInbox()).toHaveLength(1);
    await scan('10:00');
    await scan('10:01');
    await vi.waitFor(async () => expect(await readInbox()).toHaveLength(2), { timeout: 6_000 });
    const evening = (await readInbox()).find(({ target }) => target.path !== morning.target.path)!;
    expect(await (await admin.fetch(digestPath(evening.target.path))).json()).toMatchObject({ data: { items: [{ label: 'Evening server', offsetDays: -1 }] } });
    expect(emails).toHaveLength(1);
    expect(await (await admin.fetch('/inventoryReminders/history')).json()).toMatchObject({
      data: [{ localTime: '18:00', emailStatus: 'skipped' }, { localTime: '09:00' }],
    });
  } finally {
    transport.mockRestore();
  }
});
