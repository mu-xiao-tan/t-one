import type { InventoryField, InventoryKind } from '../../../shared/inventory.js';

const fieldGroups = ['basic', 'access', 'billing', 'relations', 'config', 'agent'] as const;
export type InventoryFieldGroupId = (typeof fieldGroups)[number];
export interface InventoryFieldGroup {
  readonly id: InventoryFieldGroupId;
  readonly fields: readonly InventoryField[];
}

// 未列出及必填字段留在基本信息；两种视图只分组各自已获授权的字段。
const optionalFieldGroups: Partial<Record<InventoryKind, Readonly<Record<string, Exclude<InventoryFieldGroupId, 'basic'> | undefined>>>> = {
  servers: {
    account: 'access', publicIps: 'access', privateIps: 'access', managementUrl: 'access',
    openedAt: 'billing', expiresAt: 'billing', price: 'billing', remind: 'billing',
    assignee: 'relations', domains: 'relations',
    cpu: 'config', memory: 'config', disk: 'config', bandwidth: 'config', os: 'config',
    agentInventorySync: 'agent', agentNotes: 'agent',
  },
  domains: {
    registeredAt: 'billing', expiresAt: 'billing', price: 'billing', remind: 'billing',
    assignee: 'relations', servers: 'relations',
  },
  dockers: {
    ports: 'config', compose: 'config', command: 'config', deployments: 'relations',
  },
};

export function groupInventoryFields(kind: InventoryKind, fields: readonly InventoryField[]): InventoryFieldGroup[] {
  const mapping = optionalFieldGroups[kind];
  const groups: Record<InventoryFieldGroupId, InventoryField[]> = { basic: [], access: [], billing: [], relations: [], config: [], agent: [] };
  for (const field of fields) {
    const id = field.required ? 'basic' : mapping?.[field.key] ?? 'basic';
    groups[id].push(field);
  }
  return fieldGroups.flatMap((id) => groups[id].length ? [{ id, fields: groups[id] }] : []);
}
