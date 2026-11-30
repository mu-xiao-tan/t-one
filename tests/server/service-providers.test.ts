import { randomUUID } from 'node:crypto';
import {
  DEFAULT_ADMIN_CREDENTIALS,
  signIn,
} from '@nocobase/app-plugin-authentication/testing';
import { createAppTest } from '@nocobase/app-testing/server';
import { expect } from 'vitest';
import { createStandaloneServer } from '../../server/standalone.js';

const test = createAppTest({
  createServer: createStandaloneServer,
  connections: ['main'],
  config: {
    app: { publicOrigin: 'http://localhost' },
    auth: { secret: 'test-auth-secret-at-least-32-characters' },
  },
});
const path = '/serviceProviders';
const write = (
  body: unknown,
  method = 'POST',
  key = `${Date.now()}.${randomUUID()}`,
) => ({
  method,
  headers: {
    'content-type': 'application/json',
    origin: 'http://localhost',
    'Idempotency-Key': key,
  },
  body: JSON.stringify(body),
});

const provider = { name: 'Northwest Hosting', website: null, notes: null };

test('ordinary maintainers can persist and find providers; readers and unassigned users cannot write', async ({
  testApp,
  request,
}) => {
  expect((await request(path)).status).toBe(401);
  expect((await request(path, write(provider))).status).toBe(401);
  const admin = await signIn(testApp, DEFAULT_ADMIN_CREDENTIALS);

  const account = async (username: string, roles: string[]) => {
    const password = randomUUID();
    const created = await admin.fetch(
      '/users',
      write({
        username,
        name: username,
        email: `${username}@example.test`,
        password,
        roleScopes: { app: roles },
      }),
    );
    expect(created.status).toBe(201);
    return signIn(testApp, { username, password });
  };
  const maintainer = await account('providersmaintainer', [
    'service-providers-maintainer',
  ]);
  const reader = await account('providersreader', ['service-providers-reader']);
  const denied = await account('providersmember', ['member']);
  expect((await denied.fetch(path)).status).toBe(403);
  expect((await denied.fetch(path, write(provider))).status).toBe(403);

  const malformed = await maintainer.fetch(
    path,
    write({ ...provider, website: 'javascript:alert(1)' }),
  );
  expect(malformed.status).toBe(400);
  const firstWrite = write({ ...provider, name: `  ${provider.name}  ` });
  const created = await maintainer.fetch(path, firstWrite);
  expect(created.ok).toBe(true);
  const body = (await created.json()) as { data: { id: string } };
  expect(body).toMatchObject({ data: provider });
  const replay = await maintainer.fetch(path, firstWrite);
  expect(replay.headers.get('Idempotency-Replayed')).toBe('true');
  expect(await replay.json()).toEqual(body);
  const duplicate = await maintainer.fetch(path, write(provider));
  expect(duplicate.status).toBe(409);
  expect(await duplicate.json()).toMatchObject({
    error: { reason: 'SERVICE_PROVIDER_NAME_TAKEN' },
  });

  const detail = `${path}/${body.data.id}`;
  expect(await (await reader.fetch(detail)).json()).toMatchObject({
    data: { id: body.data.id, ...provider },
  });
  expect((await reader.fetch(path, write(provider))).status).toBe(403);
  const updated = {
    ...provider,
    website: 'https://northwest.example.test/',
    notes: 'Renewal is handled through the portal.',
  };
  expect((await reader.fetch(detail, write(updated, 'PATCH'))).status).toBe(
    403,
  );
  expect((await denied.fetch(detail)).status).toBe(403);
  expect((await maintainer.fetch(detail, write(updated, 'PATCH'))).ok).toBe(
    true,
  );
  const freshReader = await reader.fetch(`${path}?q=west`);
  expect(await freshReader.json()).toMatchObject({
    data: [{ id: body.data.id, ...updated }],
    meta: { total: 1 },
  });
  expect(await (await reader.fetch(detail)).json()).toMatchObject({
    data: updated,
  });
  for (const name of ['Northwind DNS', 'Southwind Hosting']) {
    expect(
      (await maintainer.fetch(path, write({ ...provider, name }))).status,
    ).toBe(201);
  }
  const readPage = async (page: number) =>
    (await reader.fetch(`${path}?q=north&pageSize=1&page=${page}`)).json();
  const [first, second] = await Promise.all([readPage(1), readPage(2)]);
  expect(first.meta.total).toBe(2);
  expect(second.meta.total).toBe(2);
  expect(first.data).toHaveLength(1);
  expect(second.data).toHaveLength(1);
  expect([first.data[0].name, second.data[0].name].sort()).toEqual([
    'Northwest Hosting',
    'Northwind DNS',
  ]);
  const collidingEdit = await maintainer.fetch(
    detail,
    write({ ...updated, name: 'Northwind DNS' }, 'PATCH'),
  );
  expect(collidingEdit.status).toBe(409);
  expect(await (await reader.fetch(detail)).json()).toMatchObject({
    data: updated,
  });
  expect((await reader.fetch(`${path}/${randomUUID()}`)).status).toBe(404);
});
