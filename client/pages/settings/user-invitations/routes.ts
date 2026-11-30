import {
  defineSystemSettingsRoutes,
  SYSTEM_SETTINGS_CATEGORIES,
} from '@nocobase/app-client/plugins';
import { UserPlus } from 'lucide-react';

export default defineSystemSettingsRoutes([
  {
    parent: SYSTEM_SETTINGS_CATEGORIES.account,
    name: 'userInvitations',
    path: '/user-invitations',
    auth: 'required',
    authz: { resource: { type: 'user', id: '*' }, action: 'invite' },
    navigation: {
      title: 'accountInvitations.title',
      description: 'accountInvitations.description',
      icon: UserPlus,
      order: -90,
    },
    componentLoader: () => import('./index.js'),
  },
]);
