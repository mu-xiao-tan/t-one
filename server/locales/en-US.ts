import type { LocaleResource } from '@nocobase/i18n';

const enUS = {
  serviceProviders: {
    errors: {
      notFound: 'The service provider was not found.',
      nameTaken: 'A service provider with this name already exists.',
    },
  },
};

export type AppServerResource = LocaleResource<typeof enUS>;

export default enUS;
