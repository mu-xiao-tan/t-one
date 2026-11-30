import type { InventoryKind } from '../../../shared/inventory.js';

export const inventoryRoutes = {
  providers: 'service-providers',
  servers: 'servers',
  domains: 'domains',
  deployments: 'deployments',
  dockers: 'dockers',
} as const satisfies Record<InventoryKind, string>;

export const inventoryActions = [
  'view', 'create', 'edit', 'batchEdit', 'import', 'export', 'delete',
] as const;
export type InventoryAction = (typeof inventoryActions)[number];

export function inventoryResource(kind: InventoryKind): string {
  return `infraBook.${kind === 'providers' ? 'serviceProviders' : kind}`;
}

export function supportsExpiry(kind: InventoryKind): boolean {
  return kind === 'servers' || kind === 'domains';
}

export function supportsServerFilter(kind: InventoryKind): boolean {
  return kind === 'deployments' || kind === 'dockers';
}

export const overlayTitles = {
  new: 'new',
  detail: 'detail',
  'detail-edit': 'edit',
  edit: 'edit',
  batch: 'batch',
  'batch-remove': 'batchRemove',
  import: 'importFile',
  remove: 'remove',
  renew: 'renew',
  'detail-maintenance': 'maintenance',
} as const;

export type InventoryOverlay = keyof typeof overlayTitles;

export function overlayTitle(kind: InventoryKind, overlay: InventoryOverlay): string {
  if (overlay === 'new' || overlay === 'edit' || overlay === 'detail-edit' || overlay === 'detail') {
    return `inventory.${kind}.${overlayTitles[overlay]}`;
  }
  return `inventory.${overlayTitles[overlay]}.title`;
}
