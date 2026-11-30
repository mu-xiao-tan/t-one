import { isIP } from 'node:net';
import { domainToASCII } from 'node:url';
import { ApiError } from '@nocobase/app-server/router';
import { isUniqueConstraintViolation, RepositoryError } from '@nocobase/db';
import { inventory, type InventoryField, type InventoryKind } from '../../shared/inventory.js';
import { isProviderLogoUrl, maxProviderLogoThumbnailLength, maxProviderLogoUrlLength } from '../../shared/provider-logo-url.js';
import { jpegThumbnailPrefix } from '../../shared/thumbnail-image.js';
import { isJpegThumbnail } from '../config/avatar-image.js';

export const inventoryIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const userIdPattern = /^[a-z0-9_-]{1,64}$/i;
export const maxRelationIds = 100;
export const maxBatchIds = 100;

export function invalidField(field: string, description: string): ApiError {
  return new ApiError({
    status: 'INVALID_ARGUMENT', reason: 'INVALID_INVENTORY_FIELD', domain: 't-one',
    message: 'An inventory field is invalid.', fieldViolations: [{ field, description }],
  });
}

export function denied(): ApiError {
  return new ApiError({ status: 'PERMISSION_DENIED', reason: 'AUTHORIZATION_DENIED', domain: 'authorization', message: 'This inventory operation is not permitted.' });
}

export function missing(): ApiError {
  return new ApiError({ status: 'NOT_FOUND', reason: 'INVENTORY_NOT_FOUND', domain: 't-one', message: 'The inventory record was not found.' });
}

export function expiryChanged(): ApiError {
  return new ApiError({ status: 'ABORTED', reason: 'INVENTORY_EXPIRY_CHANGED', domain: 't-one', message: 'The expiry date changed; reload the record and try again.' });
}

export function validDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) return false;
  const stamp = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(stamp.getTime()) && stamp.toISOString().slice(0, 10) === value;
}

export function renewDate(date: string, years: number): string {
  const year = Number(date.slice(0, 4)) + years;
  if (year > 9999) throw invalidField('years', 'The resulting expiry year must not exceed 9999.');
  const renewed = `${String(year).padStart(4, '0')}${date.slice(4)}`;
  return validDate(renewed) ? renewed : `${renewed.slice(0, 8)}28`;
}

export type InventoryValue = string | number | boolean | string[] | null;

function relationValue(field: InventoryField, value: unknown): string | string[] {
  const pattern = field.target === 'users' ? userIdPattern : inventoryIdPattern;
  if (field.multiple) {
    if (value === null) return [];
    if (!Array.isArray(value) || value.length > maxRelationIds || !value.every((id: unknown) => typeof id === 'string' && pattern.test(id))) {
      throw invalidField(field.key, `Provide at most ${maxRelationIds} record IDs.`);
    }
    return [...new Set<string>(value)];
  }
  if (typeof value !== 'string' || !pattern.test(value)) throw invalidField(field.key, 'Provide a valid record ID.');
  return value;
}

function normalizeValue(kind: InventoryKind, field: InventoryField, value: unknown): InventoryValue {
  const { key, type, required } = field;
  if (value === null || (typeof value === 'string' && value.trim() === '')) {
    if (required || type === 'boolean') throw invalidField(key, 'This field must have a value.');
    if (field.multiple || type === 'ips') return [];
    return null;
  }
  if (type === 'relation') return relationValue(field, value);
  if (type === 'boolean') {
    if (typeof value !== 'boolean') throw invalidField(key, 'Provide true or false.');
    return value;
  }
  if (type === 'number' || type === 'integer') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER ||
        (type === 'integer' && (!Number.isInteger(value) || value > 2_147_483_647))) {
      throw invalidField(key, 'Provide a non-negative number within the accepted range.');
    }
    if (key === 'price' && !/^\d{1,13}(?:\.\d{1,2})?$/.test(String(value))) {
      throw invalidField(key, 'Use up to thirteen integer digits and two decimal places.');
    }
    return value;
  }
  if (type === 'ips') {
    if (!Array.isArray(value) || value.length > 100) throw invalidField(key, 'Provide a list of up to 100 IP addresses.');
    const addresses = new Set<string>();
    for (const raw of value as unknown[]) {
      if (typeof raw !== 'string') throw invalidField(key, 'Provide IPv4 or IPv6 addresses without a zone suffix.');
      const ip = raw.trim();
      const version = isIP(ip);
      if (!version || ip.includes('%')) throw invalidField(key, 'Provide IPv4 or IPv6 addresses without a zone suffix.');
      addresses.add(version === 6 ? new URL(`http://[${ip}]/`).hostname.slice(1, -1) : ip);
    }
    return [...addresses];
  }
  if (typeof value !== 'string') throw invalidField(key, 'Provide a text value.');
  const text = value.trim();
  if (type === 'date') {
    if (!validDate(text)) throw invalidField(key, 'Provide a real date in YYYY-MM-DD format.');
    return text;
  }
  if ((kind === 'domains' && key === 'domain') || (kind === 'deployments' && key === 'subdomain')) {
    if (kind === 'deployments' && text === '@') return text;
    const name = domainToASCII((kind === 'domains' ? text.replace(/\.$/, '') : text).toLowerCase());
    if (name.length > 253 || (kind === 'domains' && !name.includes('.')) ||
        !name.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) {
      throw invalidField(key, 'Provide a valid DNS name or subdomain prefix.');
    }
    return name;
  }
  if (kind === 'providers' && key === 'logoUrl') {
    if (text.startsWith(jpegThumbnailPrefix)) {
      if (!isJpegThumbnail(text, maxProviderLogoThumbnailLength)) {
        throw invalidField(key, 'Provide a 192 × 192 JPEG thumbnail that fits in an Excel text cell.');
      }
      return text;
    }
    if (!isProviderLogoUrl(text)) {
      throw invalidField(key, `Provide an absolute HTTPS image URL without credentials (at most ${maxProviderLogoUrlLength} characters).`);
    }
    return text;
  }
  if (type === 'url') {
    const url = URL.parse(text);
    const max = kind === 'providers' && key === 'website' ? 500 : 2048;
    if (!/^https?:\/\/[^/\\?#]/i.test(text) || !url?.hostname || url.username || url.password || text.length > max) {
      throw invalidField(key, `Provide an absolute HTTP(S) URL without credentials (at most ${max} characters).`);
    }
    return text;
  }
  const maximum = kind === 'providers' && key === 'name' ? 120
    : kind === 'providers' && key === 'notes' ? 2000
    : key === 'compose' || key === 'command' ? 32_000
    : type === 'multiline' ? 4000 : 255;
  if (text.length > maximum) throw invalidField(key, `Use at most ${maximum} characters.`);
  return text;
}

export function inventoryValues(kind: InventoryKind, input: Record<string, unknown>, allowed: readonly string[], create: boolean): Map<string, InventoryValue> {
  const { fields } = inventory[kind];
  const result = new Map<string, InventoryValue>();
  for (const [key, value] of Object.entries(input)) {
    const field = fields.find((field) => field.key === key);
    if (!field) throw invalidField(key, 'This is not an inventory input field.');
    if (!allowed.includes(key)) throw denied();
    result.set(key, normalizeValue(kind, field, value));
  }
  if (create) {
    for (const { key, required } of fields) {
      if (required && !result.has(key)) throw invalidField(key, 'Provide a value for this required field.');
    }
  }
  if (result.size === 0) throw invalidField('values', 'Provide at least one inventory field.');
  return result;
}

export function inventoryDatabaseError(error: unknown): unknown {
  if (isUniqueConstraintViolation(error)) {
    return new ApiError({ status: 'ALREADY_EXISTS', reason: 'INVENTORY_DUPLICATE', domain: 't-one', message: 'An inventory record already uses this unique value.', cause: error });
  }
  if (error instanceof RepositoryError && error.code === 'RECORD_NOT_FOUND') return missing();
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    const code: unknown = Reflect.get(cause, 'code');
    const errno: unknown = Reflect.get(cause, 'errno');
    if (code === '23503' || code === 'SQLITE_CONSTRAINT_FOREIGNKEY' || errno === 1451 || errno === 1452 ||
        (code === 'SQLITE_CONSTRAINT_TRIGGER' && cause.message.endsWith('FOREIGN KEY constraint failed'))) {
      return new ApiError({ status: 'ABORTED', reason: 'INVENTORY_REFERENCED', domain: 't-one', message: 'The operation conflicts with inventory references.', cause: error });
    }
  }
  return error;
}

export function workbookRowError(row: number, error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  return new ApiError({
    status: error.status, reason: error.reason, domain: error.domain, message: `Workbook row ${row}: ${error.message}`,
    metadata: { ...error.metadata, row },
    fieldViolations: error.fieldViolations?.map(({ field, description }) => ({ field: `rows.${row}.${field}`, description })),
    cause: error,
  });
}
