/// <reference lib="dom" />
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';

const entry = process.env.APP_URL;
const adminName = process.env.STARTER_TEST_ADMIN_USERNAME;
const adminPassword = process.env.STARTER_TEST_ADMIN_PASSWORD;
const app = entry ? new URL(`${entry.replace(/\/+$/, '')}/`) : undefined;

test.skip(
  !adminName || !adminPassword || !app,
  'Set APP_URL and the disposable administrator credentials.',
);

function url(path: string): string {
  return new URL(path, app).href;
}

function headers(): Record<string, string> {
  return {
    Origin: new URL(url('')).origin,
    'Idempotency-Key': `${Date.now()}.${randomUUID()}`,
  };
}

async function signIn(
  page: Page,
  username: string,
  password: string,
): Promise<void> {
  await page.goto(url('login'));
  await page.getByLabel('Username or email').fill(username);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Open account menu' }),
  ).toBeVisible();
}

test('invitation-only account lifecycle from a fresh starter application', async ({
  browser,
  page,
}) => {
  expect(['localhost', '127.0.0.1', '[::1]']).toContain(app?.hostname);
  const suffix = randomBytes(5).toString('hex');
  const email = `starter-${suffix}@example.test`;
  const password = randomBytes(18).toString('base64url');
  const nextPassword = randomBytes(18).toString('base64url');
  const role = `starter-reader-${suffix}`;

  await page.goto(url('register'));
  await expect(page).toHaveURL(url('login'));
  const registration = await page.request.post(url('api/auth/sign-up/email'), {
    headers: headers(),
    data: { name: 'Uninvited', email, password },
  });
  expect(registration.status()).toBe(400);
  expect(await registration.json()).toMatchObject({
    code: 'EMAIL_PASSWORD_SIGN_UP_DISABLED',
  });

  await signIn(page, adminName!, adminPassword!);
  await page.goto(url('settings/users'));
  await expect(
    page.getByRole('heading', { name: 'Users', exact: true }),
  ).toBeVisible();
  await page.getByRole('link', { name: 'User invitations' }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Invite user' }).click();
  await expect(
    page.getByText('Email was not sent. Share this invitation link privately.'),
  ).toBeVisible();
  const invite = await page.getByLabel('Invitation link').inputValue();
  expect(new URL(invite).origin).toBe(app?.origin);

  const memberContext = await browser.newContext({
    viewport: { width: 390, height: 740 },
    isMobile: true,
    hasTouch: true,
  });
  try {
    const member = await memberContext.newPage();
    await member.goto(invite);
    await member.getByLabel('Name', { exact: true }).fill('Invited member');
    await member.getByLabel('Password', { exact: true }).fill(password);
    await member
      .getByRole('button', { name: 'Create account and join' })
      .click();
    await expect(
      member.getByRole('button', { name: 'Open account menu' }),
    ).toBeVisible();
    await expect(
      member.getByRole('link', { name: 'Application settings', exact: true }),
    ).toHaveCount(0);
    await member.goto(url('settings/user-invitations'));
    await expect(
      member.getByText('Access denied', { exact: true }),
    ).toBeVisible();
    expect((await member.request.get(url('api/users'))).status()).toBe(403);
    expect(
      (
        await member.request.post(url('api/users/invitations'), {
          headers: headers(),
          data: { emails: ['forbidden@example.test'] },
        })
      ).status(),
    ).toBe(403);

    const session = await member.request.get(url('api/auth/get-session'));
    const {
      user: { id },
    } = (await session.json()) as { user: { id: string } };
    expect(id).toBeTruthy();
    const createRole = await page.request.post(
      url('api/authorization/permissionSets'),
      {
        headers: headers(),
        data: {
          key: role,
          title: 'Starter user reader',
          grants: [
            {
              resource: { type: 'user', id: '*' },
              actions: [{ action: 'read' }],
            },
          ],
        },
      },
    );
    expect(createRole.status()).toBe(201);
    const roleUrl = url(`api/users/${id}/roleScopes/app`);
    const assign = await page.request.put(roleUrl, {
      headers: headers(),
      data: { value: [role] },
    });
    expect(assign.status()).toBe(200);
    const search = await member.request.get(
      url(`api/users?q=${encodeURIComponent(email)}&status=enabled`),
    );
    expect(search.status()).toBe(200);
    expect(await search.json()).toMatchObject({ data: [{ id }] });
    const revoke = await page.request.put(roleUrl, {
      headers: headers(),
      data: { value: [] },
    });
    expect(revoke.status()).toBe(200);
    expect((await member.request.get(url('api/users'))).status()).toBe(403);

    const originalUrl = new URL(member.url());
    const profileUrl = new URL(originalUrl);
    profileUrl.searchParams.set('personalSettings', 'profile');
    await member.getByRole('button', { name: 'Open account menu' }).click();
    await member.getByRole('menuitem', { name: 'Personal settings' }).click();
    await expect(member).toHaveURL(profileUrl.href);
    const personal = member.getByRole('dialog', { name: 'Personal settings' });
    await expect(
      personal.getByRole('heading', { name: 'Profile', exact: true }),
    ).toBeVisible();
    await expect
      .poll(() =>
        personal.evaluate((element) => {
          const { left, top, right, bottom } = element.getBoundingClientRect();
          return Math.max(
            Math.abs(left),
            Math.abs(top),
            Math.abs(window.innerWidth - right),
            Math.abs(window.innerHeight - bottom),
          );
        }),
      )
      .toBeLessThanOrEqual(1);
    const display = personal.getByLabel('Display name');
    const save = personal.getByRole('button', { name: 'Save', exact: true });
    await display.fill('   ');
    await save.click();
    await expect(member.getByText('Enter a display name.')).toBeVisible();
    await display.fill('Maintained profile');
    await save.click();
    await expect(member.getByText('Profile saved.')).toBeVisible();
    const avatar = member
      .getByRole('button', { name: 'Open account menu', includeHidden: true })
      .locator('img');
    await expect(avatar).toHaveCount(0);
    const rejected = await member.request.post(url('api/auth/update-user'), {
      headers: headers(),
      data: { image: 'data:image/jpeg;base64,bm90LWEtcGhvdG8=' },
    });
    expect(rejected.status()).toBe(400);
    expect(await rejected.json()).toMatchObject({
      code: 'INVALID_AVATAR_IMAGE',
    });
    const file = personal.locator('input[type=file]');
    await file.setInputFiles({
      name: 'avatar.png',
      mimeType: 'image/png',
      buffer: Buffer.from('not an image'),
    });
    await expect(
      member
        .getByRole('dialog', { name: 'Crop avatar' })
        .getByText('Choose a readable JPEG, PNG or WebP image up to 10 MB.'),
    ).toBeVisible();
    await member.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(avatar).toHaveCount(0);
    // 两侧颜色不同，检查保存的是放大后选中的蓝色区域，而不是整张原图。
    const sample = await member.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 400;
      canvas.height = 200;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'red';
      ctx.fillRect(0, 0, 200, 200);
      ctx.fillStyle = 'blue';
      ctx.fillRect(200, 0, 200, 200);
      return canvas.toDataURL().split(',')[1]!;
    });
    await file.setInputFiles({
      name: 'crop-test.png',
      mimeType: 'image/png',
      buffer: Buffer.from(sample, 'base64'),
    });
    const dialog = member.getByRole('dialog', { name: 'Crop avatar' });
    const cropArea = dialog.getByRole('group', { name: 'Image position' });
    await dialog.getByRole('slider', { name: 'Zoom' }).press('End');
    await cropArea.focus();
    for (let i = 0; i < 32; i++) await member.keyboard.press('ArrowLeft');
    await member.screenshot({
      path: test.info().outputPath('avatar-crop-mobile.png'),
    });
    await dialog.getByRole('button', { name: 'Save avatar' }).click();
    await expect(dialog).toHaveCount(0);
    await expect(avatar).toHaveAttribute('src', /^data:image\/jpeg;base64,/);
    await expect
      .poll(() =>
        avatar.evaluate((image: HTMLImageElement) => {
          if (!image.naturalWidth) return null;
          const canvas = document.createElement('canvas');
          canvas.width = canvas.height = 1;
          const ctx = canvas.getContext('2d')!;
          ctx.drawImage(image, 96, 96, 1, 1, 0, 0, 1, 1);
          const pixel = ctx.getImageData(0, 0, 1, 1).data;
          return {
            size: [image.naturalWidth, image.naturalHeight],
            blue: pixel[2]! > 220,
            red: pixel[0]! > 40,
          };
        }),
      )
      .toEqual({ size: [192, 192], blue: true, red: false });
    const savedAvatar = await avatar.getAttribute('src');
    await member.reload();
    await expect(display).toHaveValue('Maintained profile');
    await expect(avatar).toHaveAttribute('src', savedAvatar!);
    expect(
      await member.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await member.screenshot({
      path: test.info().outputPath('profile-mobile.png'),
    });
    await member.setViewportSize({ width: 1280, height: 850 });
    await member.screenshot({
      path: test.info().outputPath('profile-desktop.png'),
    });
    await personal.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(personal).toBeHidden();
    await expect(member).toHaveURL(originalUrl.href);

    await member.goto(url('me/security'));
    await member
      .getByRole('button', { name: 'Change password', exact: true })
      .click();
    await member.getByLabel('Current password', { exact: true }).fill(password);
    await member.getByLabel('New password', { exact: true }).fill(nextPassword);
    await member
      .getByLabel('Confirm new password', { exact: true })
      .fill(nextPassword);
    await member
      .getByRole('dialog')
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await expect(
      member.getByText('Password changed', { exact: true }),
    ).toBeVisible();

    expect(
      (
        await page.request.post(url(`api/users/${id}/disable`), {
          headers: headers(),
        })
      ).status(),
    ).toBe(200);
    await expect
      .poll(async () => {
        const response = await member.request.get(url('api/auth/get-session'));
        expect(response.status()).toBe(200);
        return response.json();
      })
      .toBeNull();
    expect(
      (
        await page.request.post(url(`api/users/${id}/enable`), {
          headers: headers(),
        })
      ).status(),
    ).toBe(200);
    await signIn(member, email, nextPassword);
    await member.goto(url('me'));
    await expect(member).toHaveURL(url('me/profile'));
    await expect(member.getByLabel('Display name')).toHaveValue(
      'Maintained profile',
    );
    await expect(avatar).toHaveAttribute('src', savedAvatar!);
    await member.getByRole('button', { name: 'Remove avatar' }).click();
    await expect(avatar).toHaveCount(0);
    await member.reload();
    await expect(avatar).toHaveCount(0);
  } finally {
    await memberContext.close();
  }
});
