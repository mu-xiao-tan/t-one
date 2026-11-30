import { expect, test } from '@playwright/test';

const entry = process.env.APP_URL;
const app = entry ? new URL(`${entry.replace(/\/+$/, '')}/`) : undefined;

test('登录页首次跟随浏览器语言，手动切换后刷新仍保留选择', async ({
  browser,
}) => {
  test.skip(
    !app,
    'Set APP_URL to an application with the default locale en-US.',
  );
  const context = await browser.newContext({ locale: 'zh-Hans-CN' });
  try {
    const page = await context.newPage();
    await page.goto(new URL('login', app).href);
    await expect(page.getByRole('heading', { name: '欢迎回来' })).toBeVisible();
    await page.getByRole('button', { name: /语言.*中文/ }).press('ArrowDown');
    await page.getByRole('menuitemradio', { name: 'English' }).click();
    await expect(
      page.getByRole('heading', { name: 'Welcome back' }),
    ).toBeVisible();
    await page.reload();
    await expect(
      page.getByRole('heading', { name: 'Welcome back' }),
    ).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en-US');
  } finally {
    await context.close();
  }
});
