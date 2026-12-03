import { defineSystemSettingsRoutes, SYSTEM_SETTINGS_CATEGORIES } from '@nocobase/app-client/plugins';
import { Activity } from 'lucide-react';
import { hostAgentResourceId } from '../../host-agents/model.js';

export default defineSystemSettingsRoutes([
  {
    parent: SYSTEM_SETTINGS_CATEGORIES.automation,
    name: 'hostAgentSettings',
    path: '/host-agents',
    auth: 'required',
    authz: { resource: { type: 'settings', id: hostAgentResourceId }, action: 'read' },
    navigation: {
      title: 'hostAgents.title',
      description: 'hostAgents.description',
      icon: Activity,
    },
    breadcrumb: { title: 'hostAgents.title' },
    componentLoader: () => import('./index.js'),
  },
]);
