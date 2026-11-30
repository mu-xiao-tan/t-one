import { defineSystemSettingsRoutes } from '@nocobase/app-client/plugins';
import { HardDriveDownload } from 'lucide-react';
import { PLATFORM_SETTINGS_CATEGORY } from '../platform-routes.js';

export default defineSystemSettingsRoutes([
  {
    parent: PLATFORM_SETTINGS_CATEGORY,
    name: 'dataBackup',
    path: '/data-backup',
    auth: 'required',
    authz: 'unrestricted',
    navigation: {
      title: 'dataBackup.title',
      description: 'dataBackup.description',
      icon: HardDriveDownload,
      order: 20,
    },
    breadcrumb: { title: 'dataBackup.title' },
    componentLoader: () => import('./index.js'),
  },
]);
