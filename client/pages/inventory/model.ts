import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocation, useParams, useResolvedPath } from 'react-router';
import { inventory, inventoryKinds, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { inventoryExpiryBuckets } from '../../../shared/inventory-query.js';
import { isProviderLogoThumbnail, isProviderLogoUrl, maxProviderLogoUrlLength } from '../../../shared/provider-logo-url.js';
import { inventoryResource, inventoryRoutes, type InventoryAction } from './catalog.js';

export type InventoryRecord = Readonly<Record<string, unknown>> & {
  readonly id: string;
  readonly createdAt?: string | null;
  readonly updatedAt?: string;
  readonly allowedActions?: Readonly<Partial<Record<'edit' | 'batchEdit' | 'delete', boolean>>>;
  readonly relatedCounts?: Readonly<{ servers?: number; domains?: number }>;
};

export type InventoryDetail = { readonly data: InventoryRecord };
export type InventoryList = { readonly data: readonly InventoryRecord[]; readonly meta: { readonly total: number } };
export type Choice = { readonly id: string; readonly label: string; readonly logoUrl?: string };
export type ChoiceList = { readonly data: readonly Choice[]; readonly meta: { readonly total: number } };
export type ExpiryFilter = 'expired' | 'today' | 'upcoming';
export type DraftValue = string | boolean | readonly string[];
export type Draft = Readonly<Record<string, DraftValue>>;

export const inventoryPageSize = 20;

export type FilterDefinition = {
  readonly key: string;
  readonly field: string;
  readonly alternateField?: string;
  readonly type: 'text' | 'relation' | 'linkedRelation' | 'boolean' | 'expiry' | 'date';
};

const enabledFilter = { key: 'enabled', field: 'enabled', type: 'boolean' } as const;
const expiryFilters = [
  { key: 'expiry', field: 'expiresAt', type: 'expiry' },
  { key: 'expiresFrom', field: 'expiresAt', type: 'date' },
  { key: 'expiresTo', field: 'expiresAt', type: 'date' },
  { key: 'ownerId', field: 'assignee', type: 'relation' },
  enabledFilter,
] as const;

const inventoryFilterFields = {
  providers: [{ key: 'website', field: 'website', type: 'text' }, enabledFilter],
  servers: [
    { key: 'providerId', field: 'provider', type: 'relation' },
    { key: 'region', field: 'region', type: 'text' },
    ...expiryFilters,
  ],
  domains: [
    { key: 'providerId', field: 'registrar', alternateField: 'dnsProvider', type: 'linkedRelation' },
    { key: 'registrarId', field: 'registrar', type: 'relation' },
    { key: 'dnsProviderId', field: 'dnsProvider', type: 'relation' },
    { key: 'owner', field: 'owner', type: 'text' },
    ...expiryFilters,
  ],
  deployments: [
    { key: 'domainId', field: 'domain', type: 'relation' },
    { key: 'serverId', field: 'server', type: 'relation' },
  ],
  dockers: [
    { key: 'image', field: 'image', type: 'text' },
    { key: 'serverId', field: 'server', type: 'relation' },
  ],
} as const satisfies Record<InventoryKind, readonly FilterDefinition[]>;

export type InventoryFilterKey = 'q' | 'title' | 'conditions' | (typeof inventoryFilterFields)[InventoryKind][number]['key'];
export type InventoryFilters = Readonly<Partial<Record<InventoryFilterKey, string>>> & { readonly q: string };

export function filterFields(kind: InventoryKind): readonly FilterDefinition[] {
  return [{ key: 'title', field: inventory[kind].titleField, type: 'text' }, ...inventoryFilterFields[kind]];
}

export function resetFilters(kind: InventoryKind) {
  return { ...Object.fromEntries(filterFields(kind).map(({ key }) => [key, undefined])), conditions: undefined };
}
export const maxSearchLength = 120;
export const maxFilterTextLength = 255;
export const workbookMime = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const summaryFields: Readonly<Record<InventoryKind, readonly string[]>> = {
  providers: ['website'],
  servers: ['region', 'expiresAt', 'price'],
  domains: ['owner', 'expiresAt', 'price'],
  deployments: ['domain', 'server', 'description'],
  dockers: ['image', 'server'],
};

export function readFilters(kind: InventoryKind, params: URLSearchParams): InventoryFilters {
  const userIdPattern = /^[a-z0-9_-]{1,64}$/iu;
  const inventoryIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
  const filters: Record<string, string> = { q: (params.get('q') ?? '').trim().slice(0, maxSearchLength) };
  const conditions = params.get('conditions');
  if (conditions) filters.conditions = conditions;
  for (const { key, type } of filterFields(kind)) {
    const value = params.get(key)?.trim();
    if (!value) continue;
    if ((type === 'relation' || type === 'linkedRelation') && !(key === 'ownerId' ? userIdPattern : inventoryIdPattern).test(value)) continue;
    if (type === 'boolean' && value !== 'true' && value !== 'false') continue;
    if (type === 'expiry' && !inventoryExpiryBuckets.some((bucket) => bucket === value)) continue;
    if (type === 'date' && (!/^\d{4}-\d{2}-\d{2}$/u.test(value) || !dateFromWire(value))) continue;
    filters[key] = value.slice(0, maxFilterTextLength);
  }
  return { ...filters, q: filters.q };
}

export function inventoryPath(kind: InventoryKind, id?: string): string {
  return `inventory/${kind}${id ? `/${encodeURIComponent(id)}` : ''}`;
}

export function useInventoryRoute() {
  const { pathname } = useLocation();
  const { pathname: root } = useResolvedPath('/');
  const parts = pathname.slice(root === '/' ? 1 : root.replace(/\/$/u, '').length + 1).split('/');
  const kind = inventoryKinds.find((entry) => inventoryRoutes[entry] === parts[0]);
  if (!kind) throw new Error('Inventory page mounted outside inventory routes.');
  const { id } = useParams();
  return { kind, id, operation: parts[1] === 'renew' || parts[1] === 'remove' ? parts[1] : 'maintenance' } as const;
}

export function useInventoryAccess(kind: InventoryKind, action: InventoryAction, enabled = true) {
  return useCan({ resource: { type: 'composite', id: inventoryResource(kind) }, action }, { enabled });
}

export function recordName(kind: InventoryKind, record: InventoryRecord, unnamed: string): string {
  const value = record[inventory[kind].titleField];
  return typeof value === 'string' && value ? value : unnamed;
}

export function dateFromWire(value: unknown): Date | undefined {
  if (typeof value !== 'string') return;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/u.exec(value);
  if (!match) return;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1) return;
  const date = new Date(0);
  date.setHours(12, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) return date;
}

export function dateToWire(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, '0')}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function renewedDate(current: Date, years: number): Date | undefined {
  if (!Number.isInteger(years) || years < 1 || years > 100 || current.getFullYear() + years > 9999) return;
  const next = new Date(current);
  next.setFullYear(current.getFullYear() + years);
  if (next.getMonth() !== current.getMonth()) next.setDate(0);
  return next;
}

export function selectedIds(value: unknown): string[] {
  if (Array.isArray(value)) return value.filter((id): id is string => typeof id === 'string' && Boolean(id));
  return typeof value === 'string' && value ? [value] : [];
}

export function safeWebsite(value: string): boolean {
  if (!/^https?:\/\/[^/\\?#]/iu.test(value)) return false;
  try {
    const url = new URL(value);
    return Boolean(url.hostname && !url.username && !url.password);
  } catch {
    return false;
  }
}

export function fieldDraft(field: InventoryField, value: unknown): DraftValue {
  if (field.type === 'relation') return field.multiple ? selectedIds(value) : selectedIds(value)[0] ?? '';
  if (field.type === 'boolean') return typeof value === 'boolean' ? value : field.key === 'enabled';
  if (field.type === 'ips') return Array.isArray(value) ? value.join('\n') : typeof value === 'string' ? value : '';
  if (field.type === 'date') {
    const date = dateFromWire(value);
    return date ? dateToWire(date) : '';
  }
  return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

export function clearField(field: InventoryField): null | string[] {
  return field.multiple || field.type === 'ips' ? [] : null;
}

export function fieldValue(field: InventoryField, value: DraftValue | undefined): unknown {
  if (field.type === 'relation') return field.multiple ? selectedIds(value) : selectedIds(value)[0] ?? null;
  if (typeof value === 'boolean') return value;
  const text = typeof value === 'string' ? value.trim() : '';
  if (field.type === 'ips') return text ? [...new Set(text.split(/[,\n]+/u).map((item) => item.trim()).filter(Boolean))] : [];
  if (!text) return null;
  if (field.type === 'number' || field.type === 'integer') return Number(text);
  return text;
}

export function fieldError(kind: InventoryKind, field: InventoryField, value: DraftValue | undefined, requireValue = field.required ?? false): { key: string; count?: number } | undefined {
  if (field.type === 'relation') return requireValue && !selectedIds(value).length ? { key: 'required' } : undefined;
  if (field.type === 'boolean') return;
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return requireValue ? { key: 'required' } : undefined;
  if (kind === 'providers' && field.key === 'logoUrl') {
    if (isProviderLogoThumbnail(text)) return;
    if (text.length > maxProviderLogoUrlLength) return { key: 'textLength', count: maxProviderLogoUrlLength };
    return isProviderLogoUrl(text) ? undefined : { key: 'invalidHttpsUrl' };
  }
  const count = field.key === 'notes' && kind === 'providers' ? 2000
    : field.key === 'compose' || field.key === 'command' ? 32_000
    : field.type === 'multiline' ? 4000
    : field.type === 'url' ? kind === 'providers' && field.key === 'website' ? 500 : 2048
    : field.key === 'name' && kind === 'providers' ? 120
    : field.type === 'text' ? 255 : undefined;
  if (count && text.length > count) return { key: 'textLength', count };
  if (field.type === 'url' && !safeWebsite(text)) return { key: 'invalidUrl' };
  if (field.type === 'date' && !dateFromWire(text)) return { key: 'invalidDate' };
  if (field.key === 'price' && !/^\d{1,13}(?:\.\d{1,2})?$/u.test(text)) return { key: 'invalidPrice' };
  if (field.type === 'number' && (!/^\d+(?:\.\d+)?$/u.test(text) || Number(text) > Number.MAX_SAFE_INTEGER)) return { key: 'invalidNumber' };
  if (field.type === 'integer' && (!/^\d+$/u.test(text) || Number(text) > 2_147_483_647)) return { key: 'invalidInteger' };
}
