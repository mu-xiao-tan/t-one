import AgentChecksProvider from './agent-checks.js';
import HostAgentMonitoringAlertsProvider from './host-agent-monitor-alerts.js';
import HostAgentProvider from './host-agent-permissions.js';
import InventoryPermissions from './inventory-permissions.js';
import InventoryRemindersProvider from './inventory-reminders.js';
import PlatformSettingsProvider from './platform-settings.js';
import SubmissionProvider from './submission.js';
import type { ApplicationServiceProviderConstructor } from '@nocobase/app-server/application';

const serviceProviders: readonly ApplicationServiceProviderConstructor[] = [
  SubmissionProvider,
  PlatformSettingsProvider,
  InventoryPermissions,
  InventoryRemindersProvider,
  HostAgentProvider,
  HostAgentMonitoringAlertsProvider,
  AgentChecksProvider,
];

export default serviceProviders;
