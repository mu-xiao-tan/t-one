import { ClientApplication, toasterToken } from '@nocobase/app-client';
import type { ClientServiceProviderConstructor } from '@nocobase/app-client/plugins';
import { inboxRenderersToken } from '@nocobase/app-plugin-notification-in-app/client';
import { ServiceProvider } from '@nocobase/service-provider';

import { createToaster } from './lib/toaster.js';
import { reminderInboxRenderer } from './pages/settings/inventory-reminders/inbox-renderer.js';

export class DefaultClientServiceProvider extends ServiceProvider<ClientApplication> {
  public readonly name: string = 't-one/client';
  private previousDocumentTitle: string | undefined;
  private unregisterReminderRenderer: (() => void) | undefined;

  public override register(): void {
    // What plugins and pages report through useToaster() reaches the Toaster in client/react-providers.ts from here.
    this.app.container.instance(toasterToken, createToaster());
  }

  public override boot(): Promise<void> {
    const { container } = this.app;
    if (container.has(inboxRenderersToken)) {
      this.unregisterReminderRenderer = container.resolve(inboxRenderersToken).register(reminderInboxRenderer);
    }
    const configuredTitle = this.app.config.get<unknown>('app.title');
    const title =
      typeof configuredTitle === 'string' && configuredTitle.trim()
        ? configuredTitle.trim()
        : document.title;
    this.previousDocumentTitle = document.title;
    document.title = title;
    return Promise.resolve();
  }

  public override shutdown(): Promise<void> {
    this.unregisterReminderRenderer?.();
    this.unregisterReminderRenderer = undefined;
    if (this.previousDocumentTitle !== undefined) {
      document.title = this.previousDocumentTitle;
    }
    return Promise.resolve();
  }
}

const serviceProviders: readonly ClientServiceProviderConstructor[] = [
  DefaultClientServiceProvider,
];

export default serviceProviders;
