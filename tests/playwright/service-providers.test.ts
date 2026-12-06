/// <reference lib="dom" />
import { randomUUID } from 'node:crypto';
import { expect, test, type Locator, type Page } from '@playwright/test';

const entry = process.env.APP_URL;
const adminUsername = process.env.SERVICE_PROVIDERS_TEST_ADMIN_USERNAME;
const adminPassword = process.env.SERVICE_PROVIDERS_TEST_ADMIN_PASSWORD;
const app = entry ? new URL(`${entry.replace(/\/+$/, '')}/`) : undefined;

test.skip(
  !app || !adminUsername || !adminPassword,
  'Set APP_URL and the disposable service-provider test administrator credentials.',
);

test.use({ actionTimeout: 10_000 });

function url(path: string): string {
  return new URL(path, app).href;
}

const writeHeaders = () => ({
  Origin: new URL(url('')).origin,
  'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
});

async function signIn(page: Page, username: string, password: string) {
  await page.goto(url('login'));
  await page.getByLabel('Username or email').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Open account menu' }),
  ).toBeVisible();
}

async function chooseLogo(page: Page, form: Locator, colors: [string, string]) {
  const source = await page.evaluate(([left, right]) => {
    const canvas = document.createElement('canvas');
    canvas.width = 400;
    canvas.height = 200;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = left;
    ctx.fillRect(0, 0, 200, 200);
    ctx.fillStyle = right;
    ctx.fillRect(200, 0, 200, 200);
    return canvas.toDataURL().split(',')[1]!;
  }, colors);
  await form.getByLabel('Choose logo image', { exact: true }).setInputFiles({
    name: 'provider-logo.png', mimeType: 'image/png', buffer: Buffer.from(source, 'base64'),
  });
  const adjustment = form.getByRole('region', { name: 'Adjust logo image' });
  await expect(adjustment).toBeVisible();
  await expect(form.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  return adjustment;
}

async function logoColors(image: Locator) {
  return image.evaluate((element: HTMLImageElement) => {
    if (!element.complete || !element.naturalWidth) return null;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 192;
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(element, 0, 0);
    function colorAt(x: number, y: number) {
      return Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3), (channel) => Number(channel > 128));
    }
    return {
      dimensions: [element.naturalWidth, element.naturalHeight],
      top: colorAt(96, 15), left: colorAt(45, 96), right: colorAt(145, 96),
    };
  });
}

test('a mobile maintainer can create, search, view and edit; a reader can only view', async ({
  browser,
  page,
}) => {
  // 此用例会写入账号和业务记录，只能指向一次性本机实例。
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(app?.hostname);
  await signIn(page, adminUsername!, adminPassword!);
  const spec = await page.request.get(url('api/swagger'));
  expect(spec.status()).toBe(200);
  const { paths } = (await spec.json()) as { paths: Record<string, unknown> };
  const providerPaths = Object.fromEntries(
    Object.entries(paths).map(([path, methods]) => [
      path.replace(/^\/api(?=\/)/, ''),
      methods,
    ]),
  );
  expect(providerPaths).toMatchObject({
    '/inventory/{kind}': { get: expect.any(Object), post: expect.any(Object) },
    '/inventory/{kind}/{id}': {
      get: expect.any(Object),
      patch: expect.any(Object),
    },
  });

  const suffix = randomUUID().slice(0, 8);
  const provision = async (role: 'maintainer' | 'reader') => {
    const username = `${role}${suffix}`;
    const password = randomUUID();
    const create = await page.request.post(url('api/users'), {
      headers: writeHeaders(),
      data: {
        username,
        password,
        name: username,
        email: `${username}@example.test`,
        roleScopes: { app: [`inventory-${role}`] },
      },
    });
    expect(create.status()).toBe(201);
    return { username, password };
  };
  const maintainer = await provision('maintainer');
  const reader = await provision('reader');
  const phone = await browser.newContext({
    viewport: { width: 375, height: 667 },
    isMobile: true,
    hasTouch: true,
  });
  const readOnly = await browser.newContext({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
    colorScheme: 'dark',
  });
  const name = `Harbor Hosting ${suffix}`;
  try {
    const mobile = await phone.newPage();
    await signIn(mobile, maintainer.username, maintainer.password);
    await mobile.goto(url('service-providers'));
    await expect(
      mobile.getByRole('heading', { name: 'Service providers', exact: true }),
    ).toBeVisible();
    await expect(mobile.getByRole('searchbox', { name: 'Search providers' })).toBeVisible();

    const newProvider = mobile.getByRole('button', {
      name: 'New provider',
      exact: true,
    });
    const actions = mobile.locator('main header').filter({ has: newProvider });
    const more = actions.getByRole('button', { name: 'More actions', exact: true });
    await expect(more).toBeVisible();
    await expect(actions.getByRole('button', { name: 'Batch edit', exact: true })).toHaveCount(0);
    await more.click();
    await expect(mobile.getByRole('menuitem', { name: 'Import', exact: true })).toBeVisible();
    await expect(mobile.getByRole('menuitem', { name: 'Export', exact: true })).toBeVisible();
    await mobile.keyboard.press('Escape');
    await expect(mobile.getByRole('menu')).toHaveCount(0);
    await newProvider.click();
    const create = mobile.getByRole('dialog', {
      name: 'New provider',
      exact: true,
    });
    await expect(create).toBeVisible();
    const nameInput = create.getByRole('textbox', {
      name: 'Name',
      exact: true,
    });
    await nameInput.fill(name);
    await create.getByLabel('Website', { exact: true }).fill('not-a-website');
    await create.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(create.getByLabel('Website', { exact: true })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await create
      .getByLabel('Website', { exact: true })
      .fill('https://harbor.example.test');
    await create.getByLabel('Console URL', { exact: true }).fill('https://console.harbor.example.test');
    await create.getByLabel('Notes', { exact: true }).fill('Initial note');
    const badLogo = create.getByLabel('Choose logo image', { exact: true });
    await badLogo.setInputFiles({ name: 'not-a-logo.png', mimeType: 'image/png', buffer: Buffer.from('not an image') });
    const unreadable = create.getByRole('region', { name: 'Adjust logo image' });
    await expect(unreadable.getByText('Choose a readable JPEG, PNG or WebP image up to 10 MB.')).toBeVisible();
    await expect(unreadable.getByRole('button', { name: 'Use image' })).toBeDisabled();
    await unreadable.getByRole('button', { name: 'Cancel image adjustment' }).click();

    const fullLogo = await chooseLogo(mobile, create, ['red', 'blue']);
    await fullLogo.getByRole('button', { name: 'Use image' }).click();
    const originalPreview = create.getByRole('img', { name: 'Logo preview' });
    await expect.poll(() => logoColors(originalPreview)).toEqual({
      dimensions: [192, 192], top: [1, 1, 1], left: [1, 0, 0], right: [0, 0, 1],
    });
    const originalLogo = await originalPreview.getAttribute('src');
    expect(originalLogo).toMatch(/^data:image\/jpeg;base64,/);
    await create.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(create).not.toBeVisible();
    await newProvider.click();
    await nameInput.fill(name);
    await create.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(
      create.getByText('A record with this name already exists.'),
    ).toBeVisible();
    await create.getByRole('button', { name: 'Cancel', exact: true }).click();
    const discard = mobile.getByRole('alertdialog', {
      name: 'Discard changes?',
    });
    await expect(discard).toBeVisible();
    await discard.getByRole('button', { name: 'Discard', exact: true }).click();
    await expect(create).not.toBeVisible();

    const search = mobile.getByRole('searchbox', { name: 'Search providers' });
    await search.pressSequentially('unmatched');
    await expect(mobile.getByText('No results', { exact: true })).toBeVisible();
    await search.clear();
    await search.pressSequentially(suffix);
    const record = mobile.getByRole('link', { name, exact: true });
    await expect(record).toBeVisible();
    await expect(mobile.getByRole('table')).toHaveCount(0);
    expect(
      await mobile.evaluate(
        () => document.documentElement.scrollWidth - innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    const previousQuery = new URL(mobile.url()).search;
    await expect(mobile.getByRole('checkbox', { name: /^Select / })).toHaveCount(0);
    await expect(actions.getByRole('button', { name: /Batch (edit|delete)/ })).toHaveCount(0);
    await expect(mobile.getByRole('button', { name: `More actions for ${name}` })).toBeVisible();
    expect(previousQuery).toContain(suffix);
    await record.click();
    const detail = mobile.getByRole('dialog', { name, exact: true });
    const providerGeneral = detail.getByRole('region', { name: 'General' });
    const detailLogo = providerGeneral.getByRole('img', { name: 'Logo preview' });
    await expect(detailLogo).toHaveAttribute('src', originalLogo!);
    await expect.poll(() => logoColors(detailLogo)).toEqual({
      dimensions: [192, 192], top: [1, 1, 1], left: [1, 0, 0], right: [0, 0, 1],
    });
    await expect(providerGeneral.getByText('Uploaded image', { exact: true })).toHaveCount(0);
    await expect(providerGeneral.getByRole('link', { name: 'https://harbor.example.test', exact: true })).toBeVisible();
    await expect(providerGeneral.getByRole('link', { name: 'https://console.harbor.example.test', exact: true })).toBeVisible();
    await expect(providerGeneral.getByRole('link')).toHaveCount(2);
    await expect(detail.getByText('Initial note')).toBeVisible();
    expect(await detail.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);
    const detailUrl = mobile.url();
    const detailActions = detail.getByRole('button', { name: `More actions for ${name}` });
    const [menuBox, closeBox] = await Promise.all([
      detailActions.boundingBox(),
      detail.getByRole('button', { name: 'Close', exact: true }).boundingBox(),
    ]);
    expect(menuBox).not.toBeNull();
    expect(closeBox).not.toBeNull();
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(closeBox!.x);
    expect(Math.abs(menuBox!.y + menuBox!.height / 2 - closeBox!.y - closeBox!.height / 2)).toBeLessThan(2);
    await detailActions.click();
    await mobile.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    const edit = mobile.getByRole('dialog', {
      name: 'Edit provider',
      exact: true,
    });
    await expect(edit.getByRole('tab')).toHaveCount(0);
    const notes = edit.getByLabel('Notes', { exact: true });
    const preview = edit.getByRole('img', { name: 'Logo preview' });
    expect(await preview.getAttribute('src')).toBe(originalLogo);
    await expect(edit.getByLabel('Logo URL')).toHaveValue('');
    const replacement = await chooseLogo(mobile, edit, ['lime', 'blue']);
    await replacement.getByRole('button', { name: 'Crop to square' }).click();
    const cropArea = replacement.getByRole('group', { name: 'Logo image position' });
    await replacement.getByRole('slider', { name: 'Zoom' }).press('End');
    await cropArea.focus();
    for (let i = 0; i < 64; i++) await mobile.keyboard.press('ArrowLeft');
    await replacement.getByRole('button', { name: 'Use image' }).click();
    await expect.poll(() => logoColors(preview)).toEqual({
      dimensions: [192, 192], top: [0, 0, 1], left: [0, 0, 1], right: [0, 0, 1],
    });
    const replacementLogo = await preview.getAttribute('src');
    expect(replacementLogo).not.toBe(originalLogo);
    await notes.fill('Updated on a phone');
    await edit.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(edit).not.toBeVisible();
    await expect(detail.getByText('Updated on a phone')).toBeVisible();
    await mobile.reload();
    await expect(detail.getByText('Updated on a phone')).toBeVisible();
    await expect(detailLogo).toHaveAttribute('src', replacementLogo!);
    expect(new URL(mobile.url()).search).toBe(previousQuery);
    await detail.getByRole('button', { name: `More actions for ${name}` }).click();
    await mobile.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(preview).toHaveAttribute('src', replacementLogo!);
    await edit.getByRole('button', { name: 'Remove logo' }).click();
    await expect(preview).toHaveCount(0);
    await expect(edit.getByRole('button', { name: 'Choose logo image' })).toBeFocused();
    await edit.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(edit).not.toBeVisible();
    const providerId = new URL(detailUrl).pathname.split('/').at(-1)!;
    const savedProvider = await mobile.request.get(url(`api/inventory/providers/${providerId}`));
    expect(savedProvider.status()).toBe(200);
    expect(await savedProvider.json()).toMatchObject({ data: { logoUrl: null } });

    await mobile.goto(url('service-providers'));
    await mobile.getByRole('button', { name: 'Filters', exact: true }).click();
    const filters = mobile.getByRole('dialog', { name: 'Filters' });
    await expect(filters.getByRole('tab', { name: 'Basic search' })).toHaveAttribute('aria-selected', 'true');
    await filters.getByRole('textbox', { name: 'Website', exact: true }).fill('missing.example');
    await filters.getByRole('button', { name: 'Apply filters' }).click();
    await expect(mobile.getByText('No results', { exact: true })).toBeVisible();
    await mobile.getByRole('button', { name: /^Filters/u }).click();
    await expect(filters.getByRole('textbox', { name: 'Website', exact: true })).toHaveValue('missing.example');
    await filters.getByRole('textbox', { name: 'Website', exact: true }).fill('harbor.example');
    await filters.getByRole('button', { name: 'Apply filters' }).click();
    await expect(mobile.getByRole('link', { name, exact: true })).toBeVisible();
    await more.click();
    const exported = mobile.waitForResponse((response) => new URL(response.url()).pathname.endsWith('/workbook/export'));
    await mobile.getByRole('menuitem', { name: 'Export', exact: true }).click();
    const exportColumns = mobile.getByRole('dialog', { name: 'Export columns' });
    await expect(exportColumns.getByRole('checkbox', { name: 'Record ID' })).toBeDisabled();
    await exportColumns.getByRole('checkbox', { name: 'Website', exact: true }).click();
    await exportColumns.getByRole('button', { name: 'Export', exact: true }).click();
    const workbook = await exported;
    expect(workbook.status()).toBe(200);
    expect(new URL(workbook.url()).searchParams.get('website')).toBe('harbor.example');
    expect(new URL(workbook.url()).searchParams.get('columns')?.split(',')).not.toContain('website');

    await mobile.goto(url('servers/new'));
    const serverForm = mobile.getByRole('dialog', { name: 'New server' });
    await serverForm.getByRole('textbox', { name: 'Name', exact: true }).fill(`Server ${suffix}`);
    await serverForm.getByRole('button', { name: 'Service provider', exact: true }).click();
    await mobile.getByRole('button', { name, exact: true }).click();
    await serverForm.getByRole('tab', { name: 'Configuration' }).click();
    await serverForm.getByRole('spinbutton', { name: 'CPU cores' }).fill('4');
    await serverForm.getByRole('spinbutton', { name: 'Memory (GB)' }).fill('1.5');
    await serverForm.getByRole('tab', { name: 'Renewal' }).click();
    await serverForm.getByRole('spinbutton', { name: 'Price', exact: true }).fill('-1');
    await serverForm.getByRole('tab', { name: 'General' }).click();
    await serverForm.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(serverForm.getByRole('tab', { name: 'Renewal' })).toHaveAttribute('aria-selected', 'true');
    await serverForm.getByRole('spinbutton', { name: 'Price', exact: true }).fill('12.50');
    const expiry = serverForm.getByLabel('Expiry date', { exact: true });
    await expiry.click();
    const year = mobile.getByRole('combobox', { name: 'Choose the Year', exact: true });
    const month = mobile.getByRole('combobox', { name: 'Choose the Month', exact: true });
    await year.selectOption('2037');
    await month.selectOption('7');
    await expect(mobile.getByRole('grid', { name: 'August 2037' })).toBeVisible();
    await mobile.getByRole('button', { name: 'Back to today' }).click();
    const currentYear = await mobile.evaluate(() => String(new Date().getFullYear()));
    await expect(year).toHaveValue(currentYear);
    await expect(expiry).toHaveText('Pick a date');
    await year.selectOption('2037');
    await month.selectOption('7');
    await mobile.getByRole('button', { name: /August 15th, 2037/ }).click();
    await expect(expiry).toHaveText('August 15th, 2037');
    await serverForm.getByRole('tab', { name: 'General' }).click();
    await expect(serverForm.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(`Server ${suffix}`);
    await serverForm.getByRole('button', { name: 'Save', exact: true }).click();
    await mobile.getByRole('link', { name: `Server ${suffix}`, exact: true }).click();
    await expect(mobile.getByRole('dialog').getByRole('link', { name, exact: true })).toBeVisible();
    const serverDetail = mobile.getByRole('dialog', { name: `Server ${suffix}`, exact: true });
    await expect(serverDetail.getByRole('tab', { name: 'General' })).toHaveAttribute('aria-selected', 'true');
    await expect(serverDetail.getByRole('tabpanel', { name: 'General' }).getByRole('link', { name, exact: true })).toBeVisible();
    await serverDetail.getByRole('tab', { name: 'Renewal' }).click();
    const renewal = serverDetail.getByRole('tabpanel', { name: 'Renewal' });
    await expect(renewal.getByText('12.5', { exact: true })).toBeVisible();
    await serverDetail.getByRole('tab', { name: 'Relations' }).click();
    await expect(serverDetail.getByRole('heading', { name: 'Related inventory' })).toBeVisible();
    await serverDetail.getByRole('tab', { name: 'Maintenance' }).click();
    await expect(serverDetail.getByRole('heading', { name: 'Manual maintenance' })).toBeVisible();
    await expect(serverDetail.getByText('No manual maintenance records yet.')).toBeVisible();
    await expect(serverDetail.getByRole('button', { name: 'Record maintenance' })).toBeVisible();
    await serverDetail.getByRole('tab', { name: 'Renewal' }).click();
    await serverDetail.getByRole('button', { name: `More actions for Server ${suffix}` }).click();
    await mobile.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    const serverEdit = mobile.getByRole('dialog', { name: 'Edit server' });
    await serverEdit.getByRole('tab', { name: 'Renewal' }).click();
    await expect(serverEdit.getByRole('spinbutton', { name: 'Price', exact: true })).toHaveValue('12.5');
    await expect(serverEdit.getByLabel('Expiry date', { exact: true })).toHaveText('August 15th, 2037');
    await serverEdit.getByRole('spinbutton', { name: 'Price', exact: true }).fill('18.50');
    await serverEdit.getByRole('tab', { name: 'Configuration' }).click();
    await expect(serverEdit.getByRole('spinbutton', { name: 'CPU cores' })).toHaveValue('4');
    await expect(serverEdit.getByRole('spinbutton', { name: 'Memory (GB)' })).toHaveValue('1.5');
    await serverEdit.getByRole('tab', { name: 'Agent connection' }).click();
    await serverEdit.getByRole('combobox', { name: 'Update inventory from Agent' }).click();
    await mobile.getByRole('option', { name: 'Yes', exact: true }).click();
    await serverEdit.getByRole('tab', { name: 'General' }).click();
    await serverEdit.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(serverEdit).not.toBeVisible();
    await expect(renewal.getByText('18.5', { exact: true })).toBeVisible();
    await serverDetail.getByRole('tab', { name: 'Agent connection' }).click();
    const agent = serverDetail.getByRole('tabpanel', { name: 'Agent connection' });
    await expect(agent.getByText('Update inventory from Agent')).toBeVisible();
    await expect(agent.getByText('Yes', { exact: true })).toBeVisible();

    await mobile.goto(url('domains/new'));
    const domainForm = mobile.getByRole('dialog', { name: 'New domain' });
    const domainName = `${suffix}.example.test`;
    await domainForm.getByRole('textbox', { name: 'Domain name', exact: true }).fill(domainName);
    for (const field of ['Registrar', 'DNS provider']) {
      await domainForm.getByRole('button', { name: field, exact: true }).click();
      await mobile.getByRole('button', { name, exact: true }).click();
    }
    await domainForm.getByRole('button', { name: 'Save', exact: true }).click();
    await mobile.getByRole('link', { name: domainName, exact: true }).click();
    await expect(mobile.getByRole('dialog').getByRole('link', { name, exact: true })).toHaveCount(2);
    const viewer = await readOnly.newPage();
    await signIn(viewer, reader.username, reader.password);
    await viewer.goto(detailUrl);
    const readDetail = viewer.getByRole('dialog', { name, exact: true });
    await expect(readDetail.getByText('Updated on a phone')).toBeVisible();
    await expect(readDetail.getByRole('button', { name: `More actions for ${name}` })).toHaveCount(0);
    expect((await viewer.request.patch(url(`api/inventory/providers/${providerId}`), {
      headers: writeHeaders(), data: { values: { logoUrl: replacementLogo } },
    })).status()).toBe(403);
    await viewer.goto(url('service-providers'));
    await expect(viewer.getByRole('link', { name, exact: true })).toBeVisible();
    await expect(viewer.getByRole('button', { name: /^(More actions|Batch edit)$/ })).toHaveCount(0);
    await expect(viewer.getByText('New provider', { exact: true })).toHaveCount(
      0,
    );
    await expect(
      viewer.getByRole('button', { name: `More actions for ${name}` }),
    ).toHaveCount(0);
    expect(
      (
        await viewer.request.post(url('api/inventory/providers'), {
          headers: writeHeaders(),
          data: { values: { name: 'Denied provider', website: null, notes: null } },
        })
      ).status(),
    ).toBe(403);
    await page.goto(url('service-providers'));
    await expect(
      page.getByRole('table').getByRole('link', { name, exact: true }),
    ).toBeVisible();
  } finally {
    await Promise.allSettled([phone.close(), readOnly.close()]);
  }
});
