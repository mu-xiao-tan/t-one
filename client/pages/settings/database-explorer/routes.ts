import { defineSystemSettingsRoutes } from '@nocobase/app-client/plugins';
import { Database } from 'lucide-react';
import { PLATFORM_SETTINGS_CATEGORY } from '../platform-routes.js';

export default defineSystemSettingsRoutes([
  {
    parent: PLATFORM_SETTINGS_CATEGORY,
    name: 'databaseExplorer',
    path: '/database-explorer',
    auth: 'required',
    authz: 'unrestricted',
    navigation: {
      title: 'databaseExplorer.title',
      description: 'databaseExplorer.description',
      icon: Database,
      order: 10,
    },
    breadcrumb: { title: 'databaseExplorer.title' },
    componentLoader: () => import('./index.js'),
  },
]);
