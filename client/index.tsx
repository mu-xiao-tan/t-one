import { createApp } from './app.js';
import {
  AppClientRoot,
  resolveAppBase,
  type ClientApplication,
} from '@nocobase/app-client';
import { resolveAppRuntime } from '@nocobase/app-client/runtime';
import { resolveSupportedLocale } from '@nocobase/i18n';
import { createRoot } from 'react-dom/client';

import { revealScrollbarsWhileScrolling } from './lib/scrollbar';
import locales from './locales/index.js';
import appRuntime from './runtime';
import { AppStartupError } from './startup';
import './styles.css';
import { initializeTheme } from './theme/theme-preferences';
import { themePresets } from './theme/theme-presets';

const container = document.getElementById('root');

if (!container) {
  throw new Error('Missing application root element.');
}

// Scrollbars show only while their element scrolls (client/styles.css).
revealScrollbarsWhileScrolling();

const root = createRoot(container);
let app: ClientApplication | undefined;
let applicationStarted = false;

async function start(): Promise<void> {
  try {
    // Restore preferences at normal client startup; first-paint theme matching is deferred.
    initializeTheme(
      resolveAppBase(),
      themePresets.map((preset) => preset.id),
    );
    initializeGuestLocale();

    const runtime = await resolveAppRuntime(appRuntime);

    app = createApp(runtime);
    await app.start();
    applicationStarted = true;

    root.render(<AppClientRoot app={app} />);
  } catch (startupError) {
    let error: unknown = startupError;

    if (app && applicationStarted) {
      try {
        await app.shutdown();
      } catch (shutdownError) {
        error = new AggregateError(
          [startupError, shutdownError],
          'Client Application startup and shutdown both failed.',
          { cause: startupError },
        );
      }
    }

    root.render(<AppStartupError error={error} />);
  }
}

function initializeGuestLocale(): void {
  // Users 将访客与登录账号的语言分别恢复；这里只初始化访客偏好。
  const key = `nocobase.guest-locale:${resolveAppBase()}`;
  const supported = Object.keys(locales);
  try {
    const saved = localStorage.getItem(key);
    if (saved !== null && supported.includes(saved)) return;
    for (const preferred of navigator.languages) {
      const locale = resolveSupportedLocale(preferred, supported);
      if (!locale) continue;
      localStorage.setItem(key, locale);
      return;
    }
  } catch {
    // 浏览器禁用存储时，沿用应用默认语言。
  }
}

void start();
