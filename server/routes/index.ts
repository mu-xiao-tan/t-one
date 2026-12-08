import type { Application } from '@nocobase/app-server/application';
import type { AppRouteContribution } from '@nocobase/app-server/router';
import serviceProviders from './service-providers.js';
import inventory from './inventory.js';
import inventoryWorkbook from './inventory-workbook.js';
import inventoryReminders from './inventory-reminders.js';
import dataBackup from './data-backup.js';
import hostAgents from './host-agents.js';
import agentChecks from './agent-checks.js';

const routes: readonly AppRouteContribution<Application>[] = [
  serviceProviders,
  inventory,
  inventoryWorkbook,
  inventoryReminders,
  dataBackup,
  hostAgents,
  agentChecks,
];

export default routes;
