import { authenticationToken, type AuthEnv } from '@nocobase/app-plugin-authentication';
import { authorizationToken, type AuthorizationEnv } from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError, apiErrorResponse, apiErrorResponses, apiValidator, dataResponse, defineApiRoutes,
  describeRoute, executeIdempotentMutation, listResponse, repositoryIdempotencyToken,
} from '@nocobase/app-server/router';
import { databaseManagerToken, type DatabaseConnection } from '@nocobase/db';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { inventoryKinds, type InventoryKind } from '../../shared/inventory.js';
import { maintenanceResults } from '../../shared/server-maintenance.js';
import InventoryService, { type InventoryRecord } from '../providers/inventory.js';
import type { InventoryAction } from '../providers/inventory-permissions.js';
import { inventoryIdPattern, maxBatchIds, maxRelationIds, userIdPattern, validDate } from '../providers/inventory-validation.js';
import { inventoryFilterQuery } from './inventory-filter-query.js';

const kind = z.enum(inventoryKinds);
const id = z.string().regex(inventoryIdPattern);
const date = z.string().refine(validDate, 'Expected a real date in YYYY-MM-DD format.');
const page = z.coerce.number().int().min(1).max(1_000_000).default(1);
const collectionParams = z.object({ kind });
const batchParams = z.object({ kind: kind.exclude(['providers']) });
const recordParams = z.object({ kind, id });
const maintenanceParams = z.object({ id });
const values = z.record(z.string().max(60), z.unknown());
const singleInput = z.strictObject({ values });
const batchInput = z.strictObject({ ids: z.array(id).min(1).max(maxBatchIds), values });
const renewInput = z.strictObject({ expectedExpiresAt: date, years: z.number().int().min(1).max(100) });
const maintenanceInput = z.strictObject({
  performedAt: date,
  summary: z.string().trim().min(1).max(1000),
  notes: z.string().trim().max(4000).nullable(),
  result: z.enum(maintenanceResults),
});
const maintenanceQuery = z.object({ page, pageSize: z.coerce.number().int().min(1).max(100).default(10) });
const listQuery = inventoryFilterQuery.safeExtend({
  page, pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
const choiceParams = z.object({ kind, field: z.string().min(1).max(60) });
const choiceQuery = z.object({
  q: z.string().trim().max(120).optional(), page,
  includeDisabled: z.enum(['true', 'false']).meta({ description: 'Include disabled service providers for filtering historical associations.' }).optional(),
  includeLogo: z.enum(['true', 'false']).meta({ description: 'Include readable service provider logos when resolving explicit IDs.' }).optional(),
  ids: z.string().max(maxRelationIds * 65).transform((input) => [...new Set(input.split(','))])
    .pipe(z.array(z.string().regex(userIdPattern)).min(1).max(maxRelationIds)).optional(),
});
const responseRecord = z.looseObject({
  id,
  createdAt: z.iso.datetime().nullable().optional().meta({ description: 'Creation time; null for older records without a known creation time.' }),
  updatedAt: z.iso.datetime().optional(),
  logoUrl: z.string().nullable().optional().meta({ description: 'Readable service provider logo: an absolute HTTPS URL or a bounded 192 × 192 JPEG data URL.' }),
});
const responseMaintenance = maintenanceInput.extend({
  id,
  result: maintenanceInput.shape.result.nullable(),
  registrar: z.object({ name: z.string().nullable() }).nullable(),
  registeredAt: z.iso.datetime().nullable(),
});
const responseId = z.object({ id });
const responseCount = z.object({ count: z.number().int().nonnegative() });
const responseTotal = z.object({ total: z.number().int().nonnegative() });
const responseListRecord = responseRecord.extend({
  relatedCounts: z.object({ servers: responseCount.shape.count.optional(), domains: responseCount.shape.count.optional() })
    .optional().meta({ description: 'Provider list only: counts within the caller’s destination page, View and relation scope.' }),
});
const responseChoice = z.object({ id: z.string(), label: z.string(), logoUrl: z.string().optional() });
const responseFields = z.object({
  view: z.array(z.string()), create: z.array(z.string()),
  sort: z.array(z.string()),
  edit: z.array(z.string()), batchEdit: z.array(z.string()),
});
const operationHeader = z.object({ 'idempotency-key': z.string().meta({ description: 'Timestamp in milliseconds, a dot, and a UUID v4.' }) });
const writeErrors = { ...apiErrorResponses, '404': apiErrorResponse(404), '409': apiErrorResponse(409) };
const tags = ['Inventory'];

type RouteEnv = AuthEnv & AuthorizationEnv;

const requireOperationKey = createMiddleware<RouteEnv>(async (context, next) => {
  if (!context.req.header('Idempotency-Key')) throw new ApiError({
    status: 'INVALID_ARGUMENT', reason: 'OPERATION_KEY_REQUIRED', domain: 'app',
    message: 'Standard writes require an Idempotency-Key header.',
  });
  await next();
});

export default defineApiRoutes((app: Application) => {
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const db = app.container.resolve(databaseManagerToken);
  const protection = app.container.resolve(repositoryIdempotencyToken);
  const service = new InventoryService(db, authz);
  const authenticated = [auth.required(), authz.middleware()] as const;
  const router = new Hono<RouteEnv>();

  async function keyed<T>(context: Context<RouteEnv>, operationKey: string, kind: InventoryKind, action: InventoryAction, operation: string,
    input: unknown, execute: (transaction: DatabaseConnection) => Promise<T>, verify: (saved: T) => Promise<boolean>) {
    const principal = await protection.principal(context);
    if (!principal) throw new ApiError({ status: 'PERMISSION_DENIED', reason: 'PRINCIPAL_REQUIRED', domain: 'app', message: 'An authenticated principal is required.' });
    const access = context.var.authz;
    const policyDigest = await service.replayDigest(access, kind, action);
    const result = await executeIdempotentMutation<{ policyDigest: string; record: T }>({
      connection: db.connection(), key: operationKey, principal, operation: `inventory/${kind}/${operation}`, input,
      authorize: () => undefined, // The current permission and projection were resolved above, before any receipt lookup.
      authorizeReplay: async (saved) => {
        if (saved.policyDigest !== policyDigest || !(await verify(saved.record))) throw new ApiError({
          status: 'PERMISSION_DENIED', reason: 'REPLAY_FORBIDDEN', domain: 'app', message: 'The original operation result is no longer available to this principal.',
        });
      },
      execute: async (transaction) => ({ policyDigest, record: await execute(transaction) }),
    });
    context.header('Idempotency-Replayed', String(result.replayed));
    return { data: result.data.record };
  }

  router.get('/inventoryTotals', ...authenticated, describeRoute({
    tags, summary: 'Count visible inventory by kind', operationId: 'countVisibleInventory',
    description: 'Omits kinds without page access, View and a readable record ID. Each total respects the caller’s record scope.',
    responses: { '200': dataResponse(z.partialRecord(kind, responseCount.shape.count)), ...apiErrorResponses },
  }), async (context) => context.json({ data: await service.totals(context.var.authz) }));

  router.get('/inventory/:kind', ...authenticated, createMiddleware<RouteEnv>(async (context, next) => {
    const requestedKind = kind.safeParse(context.req.param('kind'));
    if (requestedKind.success) await service.requireAction(context.var.authz, requestedKind.data, 'view');
    await next();
  }), describeRoute({
    tags, summary: 'List inventory', operationId: 'listInventory',
    description: 'Requires View. The nested condition group is ANDed with flat filters. Sort accepts readable scalar fields or a readable to-one relation name.',
    responses: { '200': listResponse(responseListRecord, responseTotal), ...apiErrorResponses },
  }), apiValidator('param', collectionParams), apiValidator('query', listQuery), async (context) =>
    context.json(await service.list(context.var.authz, context.req.valid('param').kind, context.req.valid('query'))));

  router.get('/inventory/:kind/expiryCounts', ...authenticated, describeRoute({
    tags, summary: 'Count inventory records by expiry', operationId: 'countInventoryExpiry',
    description: 'Requires View and the expiry date field. Counts apply all filters except the selected quick bucket. Reminder counts require a readable reminder switch.',
    responses: { '200': dataResponse(z.object({
      total: responseCount.shape.count, upcoming: responseCount.shape.count, today: responseCount.shape.count,
      expired: responseCount.shape.count, missing: responseCount.shape.count, reminders: responseCount.shape.count.optional(),
    })), ...apiErrorResponses },
  }), apiValidator('param', collectionParams), apiValidator('query', inventoryFilterQuery), async (context) => context.json({
    data: await service.expiryCounts(context.var.authz, context.req.valid('param').kind, context.req.valid('query')),
  }));

  router.get('/inventory/:kind/choices/:field', ...authenticated, describeRoute({
    tags, summary: 'List eligible inventory association choices', operationId: 'listInventoryChoices', responses: { '200': listResponse(responseChoice, responseTotal), ...apiErrorResponses },
  }), apiValidator('param', choiceParams), apiValidator('query', choiceQuery), async (context) => {
    const { kind, field } = context.req.valid('param');
    return context.json(await service.choices(context.var.authz, kind, field, context.req.valid('query')));
  });

  router.get('/inventory/servers/:id/maintenance', ...authenticated, describeRoute({
    tags, summary: 'List server maintenance records', operationId: 'listInventoryServerMaintenance',
    description: 'Newest performed date first. Older records have null result, registrar and registration time.',
    responses: { '200': listResponse(responseMaintenance, responseTotal), ...apiErrorResponses, '404': apiErrorResponse(404) },
  }), apiValidator('param', maintenanceParams), apiValidator('query', maintenanceQuery), async (context) =>
    context.json(await service.listMaintenance(context.var.authz, context.req.valid('param').id, context.req.valid('query'))));

  router.get('/inventory/:kind/formFields', ...authenticated, describeRoute({
    tags, summary: 'Get permitted inventory form fields', operationId: 'getInventoryFormFields',
    responses: { '200': dataResponse(responseFields), ...apiErrorResponses },
  }), apiValidator('param', collectionParams), async (context) =>
    context.json({ data: await service.formFields(context.var.authz, context.req.valid('param').kind) }));

  router.get('/inventory/:kind/:id', ...authenticated, describeRoute({
    tags, summary: 'Get an inventory record', operationId: 'getInventory', responses: { '200': dataResponse(responseRecord), ...apiErrorResponses, '404': apiErrorResponse(404) },
  }), apiValidator('param', recordParams), async (context) => {
    const { kind, id } = context.req.valid('param');
    return context.json({ data: await service.get(context.var.authz, kind, id) });
  });

  router.post('/inventory/:kind', ...authenticated, describeRoute({
    tags, summary: 'Create an inventory record', operationId: 'createInventory', responses: { '201': dataResponse(responseRecord), ...writeErrors },
  }), requireOperationKey, apiValidator('header', operationHeader), apiValidator('param', collectionParams), apiValidator('json', singleInput), async (context) => {
    const { kind } = context.req.valid('param');
    const input = context.req.valid('json');
    const access = context.var.authz;
    return context.json(await keyed(context, context.req.valid('header')['idempotency-key'], kind, 'create', 'create', input,
      (transaction) => service.save(access, kind, input.values, transaction),
      (saved: InventoryRecord) => service.verifyReplay(access, kind, 'create', [], saved)), 201);
  });

  router.post('/inventory/:kind/batch', ...authenticated, describeRoute({
    tags, summary: 'Batch edit inventory records', operationId: 'batchEditInventory', responses: { '200': dataResponse(responseCount), ...writeErrors },
  }), requireOperationKey, apiValidator('header', operationHeader), apiValidator('param', batchParams), apiValidator('json', batchInput), async (context) => {
    const { kind } = context.req.valid('param');
    const { ids, values } = context.req.valid('json');
    const access = context.var.authz;
    return context.json(await keyed(context, context.req.valid('header')['idempotency-key'], kind, 'batchEdit', 'batch', { ids: [...new Set(ids)].sort(), values },
      (transaction) => service.batch(access, kind, ids, values, transaction),
      () => service.verifyReplay(access, kind, 'batchEdit', ids)));
  });

  router.post('/inventory/:kind/batchRemove', ...authenticated, describeRoute({
    tags, summary: 'Remove selected inventory records atomically', operationId: 'batchRemoveInventory',
    description: 'Requires View and Delete on every selected record. Duplicate IDs are ignored; any missing, unavailable or referenced record prevents all deletions.',
    responses: { '200': dataResponse(responseCount), ...writeErrors },
  }), requireOperationKey, apiValidator('header', operationHeader), apiValidator('param', batchParams), apiValidator('json', z.strictObject({ ids: z.array(id).min(1).max(maxBatchIds) })), async (context) => {
    const { kind } = context.req.valid('param');
    const ids = [...new Set(context.req.valid('json').ids)].sort();
    const access = context.var.authz;
    return context.json(await keyed(context, context.req.valid('header')['idempotency-key'], kind, 'delete', 'batchRemove', { ids },
      (transaction) => service.batchRemove(access, kind, ids, transaction),
      () => service.verifyReplay(access, kind, 'delete', ids)));
  });

  router.post('/inventory/servers/:id/maintenance', ...authenticated, describeRoute({
    tags, summary: 'Record work performed offline', operationId: 'createInventoryServerMaintenance',
    description: 'The server records the authenticated registrar and the current registration time.',
    responses: { '201': dataResponse(responseMaintenance), ...writeErrors },
  }), requireOperationKey, apiValidator('header', operationHeader), apiValidator('param', maintenanceParams), apiValidator('json', maintenanceInput), async (context) => {
    const { id } = context.req.valid('param');
    const input = context.req.valid('json');
    const normalized = { ...input, notes: input.notes || null };
    const access = context.var.authz;
    return context.json(await keyed(context, context.req.valid('header')['idempotency-key'], 'servers', 'edit', `${id}/maintenance`, normalized,
      (transaction) => service.createMaintenance(access, id, normalized, transaction),
      (saved) => service.verifyMaintenanceReplay(access, id, saved)), 201);
  });

  router.post('/inventory/:kind/:id/renew', ...authenticated, describeRoute({
    tags, summary: 'Record a completed inventory renewal', operationId: 'renewInventory', responses: { '200': dataResponse(responseRecord), ...writeErrors },
  }), requireOperationKey, apiValidator('header', operationHeader), apiValidator('param', recordParams), apiValidator('json', renewInput), async (context) => {
    const { kind, id } = context.req.valid('param');
    const input = context.req.valid('json');
    const access = context.var.authz;
    return context.json(await keyed(context, context.req.valid('header')['idempotency-key'], kind, 'edit', `${id}/renew`, input,
      (transaction) => service.renew(access, kind, id, input.expectedExpiresAt, input.years, transaction),
      (saved: InventoryRecord) => service.verifyReplay(access, kind, 'edit', [id], saved)));
  });

  router.post('/inventory/:kind/:id/remove', ...authenticated, describeRoute({
    tags, summary: 'Remove an unreferenced inventory record', operationId: 'removeInventory', responses: { '200': dataResponse(responseId), ...writeErrors },
  }), requireOperationKey, apiValidator('header', operationHeader), apiValidator('param', recordParams), async (context) => {
    const { kind, id } = context.req.valid('param');
    const access = context.var.authz;
    return context.json(await keyed(context, context.req.valid('header')['idempotency-key'], kind, 'delete', `${id}/remove`, { id },
      (transaction) => service.remove(access, kind, id, transaction),
      () => service.verifyReplay(access, kind, 'delete', [id])));
  });

  router.patch('/inventory/:kind/:id', ...authenticated, describeRoute({
    tags, summary: 'Edit an inventory record', operationId: 'editInventory', responses: { '200': dataResponse(responseRecord), ...writeErrors },
  }), requireOperationKey, apiValidator('header', operationHeader), apiValidator('param', recordParams), apiValidator('json', singleInput), async (context) => {
    const { kind, id } = context.req.valid('param');
    const input = context.req.valid('json');
    const access = context.var.authz;
    return context.json(await keyed(context, context.req.valid('header')['idempotency-key'], kind, 'edit', `${id}/edit`, input,
      (transaction) => service.save(access, kind, input.values, transaction, id),
      (saved: InventoryRecord) => service.verifyReplay(access, kind, 'edit', [id], saved)));
  });

  return new Hono().route('/', router);
});
