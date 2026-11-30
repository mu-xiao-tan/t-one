import {
  createTestI18nRuntime,
  TestI18nProvider,
} from '@nocobase/i18n/testing';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import enUS from '../../client/locales/en-US.js';

const runtime = await createTestI18nRuntime({
  application: { namespace: 't-one', resources: enUS },
});

const projectLink = { name: 'Open project website' };

async function renderFooter() {
  // 每次切换模块级清单后重载页脚；路由和侧栏 Provider 必须与重载后的页脚共用上下文。
  const { MemoryRouter } = await import('react-router');
  const { SidebarProvider } = await import('#components/ui/sidebar');
  const { TooltipProvider } = await import('#components/ui/tooltip');
  const { AppSidebarFooter } =
    await import('../../client/layouts/components/sidebar-footer.js');
  return render(
    <TestI18nProvider runtime={runtime}>
      <MemoryRouter>
        <SidebarProvider>
          <TooltipProvider>
            <AppSidebarFooter />
          </TooltipProvider>
        </SidebarProvider>
      </MemoryRouter>
    </TestI18nProvider>,
  );
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
});

// 页脚在模块加载时读取清单，每个用例替换清单后再载入页脚。
afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('../../package.json');
  vi.resetModules();
});

it('prefers the release site when a repository is also configured', async () => {
  vi.doMock('../../package.json', () => ({
    default: {
      name: 'example-app',
      displayName: 'Example App',
      version: '1.4.0',
      homepage: 'https://example.test/releases',
      repository: { url: 'git+https://example.test/example-app.git' },
    },
  }));
  await renderFooter();

  const link = screen.getByRole('link', projectLink);
  expect(link).toHaveAttribute('href', 'https://example.test/releases');
  expect(link).toHaveAttribute('target', '_blank');
  expect(screen.getByText('T-One').closest('a')).toBeNull();
  expect(screen.getByText('v1.4.0').closest('a')).toBeNull();
});

it('falls back to the repository web page when the release URL is malformed', async () => {
  vi.doMock('../../package.json', () => ({
    default: {
      name: 'example-app',
      version: '1.4.0',
      homepage: 'not-a-url',
      repository: 'git+https://example.test/example-app.git',
    },
  }));
  await renderFooter();

  expect(screen.getByRole('link', projectLink)).toHaveAttribute(
    'href',
    'https://example.test/example-app',
  );
});

it('shows software information without a link or arrow when URLs are unusable', async () => {
  vi.doMock('../../package.json', () => ({
    default: {
      name: 'internal-app',
      version: '1.2.0',
      homepage: 'file:///releases',
      repository: { url: 'ssh://example.test/internal-app.git' },
    },
  }));
  await renderFooter();

  expect(screen.getByText('T-One')).toBeVisible();
  expect(screen.getByText('v1.2.0')).toBeVisible();
  expect(screen.queryByRole('link', projectLink)).not.toBeInTheDocument();
});
