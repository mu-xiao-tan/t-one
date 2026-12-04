import { z } from 'zod';
import { inventoryExpiryBuckets, inventoryQueryLimits, parseInventoryConditions } from '../../shared/inventory-query.js';
import { inventoryIdPattern, userIdPattern, validDate } from '../providers/inventory-validation.js';

const text = z.string().trim().min(1).max(255);
const id = z.string().regex(inventoryIdPattern);
const date = z.string().refine(validDate, 'Expected a real date in YYYY-MM-DD format.');

export const inventoryFilterQuery = z.strictObject({
  q: z.string().trim().max(120).optional(),
  conditions: z.string().max(inventoryQueryLimits.encoded).meta({
    description: 'JSON condition group {op: and|or, conditions: [...]}. Leaves are {field, op, value}; the group is ANDed with flat filters.',
  }).transform((encoded, ctx) => {
    const group = parseInventoryConditions(encoded);
    if (group) return group;
    ctx.addIssue({ code: 'custom', message: 'Expected a non-empty condition group with valid operators, values and size.' });
    return z.NEVER;
  }).optional(),
  title: text.meta({ description: 'Case-insensitive substring of the inventory title.' }).optional(),
  website: text.meta({ description: 'Case-insensitive substring of the provider website.' }).optional(),
  enabled: z.enum(['true', 'false']).meta({ description: 'Enabled state of providers, servers or domains.' }).optional(),
  region: text.meta({ description: 'Case-insensitive substring of the server region.' }).optional(),
  owner: text.meta({ description: 'Case-insensitive substring of the domain registrant.' }).optional(),
  image: text.meta({ description: 'Case-insensitive substring of the Docker image.' }).optional(),
  expiry: z.enum(inventoryExpiryBuckets).meta({ description: 'Quick bucket: relative UTC expiry, enabled reminder switch, or missing expiry date.' }).optional(),
  expiresFrom: date.optional().meta({ format: 'date', description: 'Earliest server or domain expiry, inclusive.' }),
  expiresTo: date.optional().meta({ format: 'date', description: 'Latest server or domain expiry, inclusive.' }),
  ownerId: z.string().regex(userIdPattern).meta({ description: 'Server or domain assignee ID.' }).optional(),
  serverId: id.meta({ description: 'Deployment or Docker server ID.' }).optional(),
  providerId: id.meta({ description: 'Service provider ID: server provider, or any readable registrar or DNS provider on a domain.' }).optional(),
  registrarId: id.meta({ description: 'Domain registrar ID.' }).optional(),
  dnsProviderId: id.meta({ description: 'Domain DNS provider ID.' }).optional(),
  domainId: id.meta({ description: 'Deployment domain ID.' }).optional(),
  sort: z.string().min(1).max(60).optional(),
  order: z.enum(['asc', 'desc']).optional(),
}).refine(({ expiresFrom, expiresTo }) => !expiresFrom || !expiresTo || expiresFrom <= expiresTo, {
  path: ['expiresTo'], message: 'The end date must be on or after the start date.',
});

export type InventoryFilters = z.infer<typeof inventoryFilterQuery>;
