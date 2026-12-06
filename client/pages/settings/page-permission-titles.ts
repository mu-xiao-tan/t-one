import type { PagePermissionTitles } from '@nocobase/app-plugin-authorization/client/settings';

import { inventoryKinds, supportsInventoryBatch } from '../../../shared/inventory.js';
import { inventoryRoutes, overlayTitle, supportsExpiry, type InventoryOverlay } from '../inventory/catalog.js';

const common: readonly InventoryOverlay[] = ['new', 'detail', 'detail-edit', 'edit', 'import', 'remove'];

/** Permission labels for application pages without navigation/breadcrumb titles (including overlays).
 * Keys are existing route names; values are application translation keys.
 * Do not add navigation/breadcrumbs or change authorization ids just to name a permission.
 */
export const pagePermissionTitles: PagePermissionTitles = {
  agentChartNew: 'hostAgents.workspace.addChart',
  agentChartEdit: 'hostAgents.workspace.editChart',
  agentCheckNew: 'agentChecks.new',
  agentCheckEdit: 'agentChecks.edit',
  agentCheckDetail: 'agentChecks.details',
  'servers-detail-deployments-new': overlayTitle('deployments', 'new'),
  'servers-detail-dockers-new': overlayTitle('dockers', 'new'),
  ...Object.fromEntries(inventoryKinds.flatMap((kind) => {
    const overlays: InventoryOverlay[] = [...common];
    if (supportsInventoryBatch(kind)) overlays.push('batch', 'batch-remove');
    if (supportsExpiry(kind)) overlays.push('renew');
    if (kind === 'servers') overlays.push('detail-maintenance');
    return overlays.map((overlay) => [`${inventoryRoutes[kind]}-${overlay}`, overlayTitle(kind, overlay)]);
  })),
};
