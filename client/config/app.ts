import { defineAppConfig, type AppConfigFactory } from '@nocobase/app-client';

export const DEFAULT_APP_TITLE = 'T-One';

const app: AppConfigFactory<{ title: string }> = defineAppConfig(
  (_runtime) => ({
    title: DEFAULT_APP_TITLE,
  }),
);
export default app;
