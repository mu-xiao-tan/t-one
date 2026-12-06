import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { z } from 'zod';

const entry = process.env.APP_URL;
const username = process.env.SERVICE_PROVIDERS_TEST_ADMIN_USERNAME;
const password = process.env.SERVICE_PROVIDERS_TEST_ADMIN_PASSWORD;
const app = entry ? new URL(`${entry.replace(/\/+$/, '')}/`) : undefined;
const url = (path: string) => new URL(path, app).href;
test.skip(!app || !username || !password, 'Set APP_URL and disposable inventory test credentials.');

for (const width of [375, 400]) {
  test(`records host resources, maintenance and a scoped export at ${width}px`, async ({ page }) => {
    expect(app?.hostname).toBe('127.0.0.1');
    await page.setViewportSize({ width, height: 667 });
    await page.goto(url('login'));
    await page.getByLabel('Username or email').fill(username!);
    await page.getByLabel('Password', { exact: true }).fill(password!);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Open account menu' })).toBeVisible();
    const suffix = randomUUID().slice(0, 8);
    const domainName = `${suffix}.example.test`;
    const serverName = `Workbench ${suffix}`;
    async function create(kind: string, values: Record<string, unknown>) {
      const res = await page.request.post(url(`api/inventory/${kind}`), {
        headers: { Origin: app!.origin, 'Idempotency-Key': `${Date.now()}.${randomUUID()}` },
        data: { values },
      });
      expect(res.status()).toBe(201);
      return z.object({ data: z.object({ id: z.string().uuid() }) }).parse(await res.json()).data.id;
    }
    const provider = await create('providers', { name: `Test provider ${suffix}` });
    await create('domains', { domain: domainName, registrar: provider, dnsProvider: provider });
    const serverId = await create('servers', { name: serverName, provider });
    const serverUrl = url(`servers/${serverId}`);
    await page.goto(serverUrl);
    const server = page.getByRole('dialog', { name: serverName, exact: true });
    await server.getByRole('tab', { name: 'Relations' }).click();
    const deployments = server.getByRole('region', { name: 'Domain deployments' });
    await expect(deployments.getByText('No domain deployments yet.')).toBeVisible();
    await deployments.getByRole('button', { name: 'New deployment' }).click();
    const deployment = page.getByRole('dialog', { name: 'New deployment' });
    await deployment.getByRole('textbox', { name: 'Subdomain prefix' }).fill('console');
    await expect(deployment.getByRole('button', { name: 'Server', exact: true })).toBeDisabled();
    await deployment.getByRole('button', { name: 'Domain name', exact: true }).click();
    await page.getByRole('button', { name: domainName, exact: true }).click();
    await deployment.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(serverUrl);
    await expect(deployments.getByText('console', { exact: true })).toBeVisible();

    const dockers = server.getByRole('region', { name: 'Docker inventory' });
    await dockers.getByRole('button', { name: 'New Docker record' }).click();
    const docker = page.getByRole('dialog', { name: 'New Docker record' });
    await docker.getByRole('textbox', { name: 'Name', exact: true }).fill('Console container');
    await docker.getByRole('textbox', { name: 'Image', exact: true }).fill('nginx:stable');
    await docker.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page).toHaveURL(serverUrl);
    await expect(dockers.getByText('nginx:stable')).toBeVisible();

    await server.getByRole('tab', { name: 'Maintenance' }).click();
    const maintenance = server.getByRole('region', { name: 'Manual maintenance' });
    await maintenance.getByRole('button', { name: 'Record maintenance' }).click();
    const form = page.getByRole('dialog', { name: 'Manual maintenance' });
    await form.getByRole('textbox', { name: 'Summary' }).fill('Checked service status');
    await form.getByRole('combobox', { name: /result/i }).click();
    await page.getByRole('option', { name: 'Success', exact: true }).click();
    await form.getByRole('button', { name: 'Record maintenance' }).click();
    await expect(page).toHaveURL(serverUrl);
    await expect(maintenance.getByText('Checked service status')).toBeVisible();
    await expect(maintenance.getByText('Success', { exact: true })).toBeVisible();
    expect(await server.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(1);

    await server.getByRole('tab', { name: 'Agent connection' }).click();
    const agent = server.getByRole('tabpanel', { name: 'Agent connection' });
    await expect(agent.getByText('Update inventory from Agent')).toBeVisible();
    await expect(agent.getByRole('link', { name: 'View monitoring' })).toHaveAttribute('href', new URL(url(`agents/monitoring?server=${serverId}`)).pathname + `?server=${serverId}`);
    await agent.getByRole('link', { name: 'View monitoring' }).click();
    await expect(page).toHaveURL(url(`agents/monitoring?server=${serverId}`));
    await expect(page.getByRole('heading', { name: 'Host monitoring', level: 1 })).toBeVisible();
    await expect(page.getByText(/No accessible servers have an Agent binding|This server has no accessible Agent binding/u)).toBeVisible();

    await page.goto(url(`dockers?serverId=${serverId}`));
    await page.getByRole('button', { name: 'More actions', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Export', exact: true }).click();
    const columns = page.getByRole('dialog', { name: 'Export columns' });
    await expect(columns.getByRole('checkbox', { name: 'Record ID' })).toBeDisabled();
    await columns.getByRole('checkbox', { name: 'Image', exact: true }).click();
    const pending = page.waitForResponse((res) => new URL(res.url()).pathname.endsWith('/workbook/export'));
    await columns.getByRole('button', { name: 'Export', exact: true }).click();
    const exported = await pending;
    expect(exported.status()).toBe(200);
    const query = new URL(exported.url()).searchParams;
    expect(query.get('serverId')).toBe(serverId);
    expect(query.get('columns')?.split(',')).not.toContain('image');
  });
}
