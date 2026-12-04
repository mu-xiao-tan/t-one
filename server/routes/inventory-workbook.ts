import { createHash } from 'node:crypto';
import {
  authenticationToken,
  type AuthEnv,
} from '@nocobase/app-plugin-authentication';
import {
  authorizationToken,
  type AuthorizationEnv,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  ApiError,
  apiErrorHandler,
  apiErrorResponse,
  apiErrorResponses,
  apiValidator,
  dataResponse,
  defineApiRoutes,
  describeRoute,
  executeIdempotentMutation,
  mutationDigest,
  repositoryIdempotencyToken,
} from '@nocobase/app-server/router';
import { databaseManagerToken } from '@nocobase/db';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { inventoryKinds, type InventoryKind } from '../../shared/inventory.js';
import {
  maxWorkbookBase64Length,
  maxWorkbookRows,
  parseInventoryWorkbook,
  workbookMimeType,
  writeInventoryWorkbook,
} from '../providers/inventory-workbook.js';
import { InventoryService } from '../providers/inventory.js';
import { inventoryFilterQuery } from './inventory-filter-query.js';

type RouteEnv = AuthEnv & AuthorizationEnv;
const kind = z.enum(inventoryKinds);
const params = z.object({ kind });
const operationHeader = z.object({ 'idempotency-key': z.string() });
const upload = z.strictObject({
  base64: z.string().min(1).max(maxWorkbookBase64Length),
});
const exportQuery = inventoryFilterQuery.safeExtend({
  columns: z.string().max(768).regex(/^(?:[a-z][a-zA-Z\d]*(?:,[a-z][a-zA-Z\d]*)*)?$/u)
    .meta({ description: 'Comma-separated permitted columns. An empty value exports record IDs only; omit to use the default columns.' }).optional(),
});
const prefix = '/inventory/:kind/workbook';
const downloads = {
  200: {
    description: 'An Excel workbook containing one worksheet.',
    content: { [workbookMimeType]: { schema: { type: 'string', format: 'binary' } } },
  },
  ...apiErrorResponses,
  400: apiErrorResponse(400, 'Invalid parameters or a workbook that exceeds the export limits.'),
} as const;

function download(context: Context<RouteEnv>, bytes: Uint8Array<ArrayBuffer>, kind: InventoryKind, nameSuffix = '') {
  return context.body(bytes, 200, {
    'Content-Type': workbookMimeType,
    'Content-Disposition': `attachment; filename="t-one-${kind}${nameSuffix}.xlsx"`,
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  });
}

export default defineApiRoutes((app: Application) => {
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const database = app.container.resolve(databaseManagerToken);
  const connection = database.connection();
  const protection = app.container.resolve(repositoryIdempotencyToken);
  const service = new InventoryService(database, authz);
  const router = new Hono<RouteEnv>();

  const authenticated = [auth.required(), authz.middleware()] as const;
  const requireAction = (action: 'import' | 'export') => createMiddleware<RouteEnv>(async (context, next) => {
    const requestedKind = kind.safeParse(context.req.param('kind'));
    if (requestedKind.success) {
      await service.requireAction(context.var.authz, requestedKind.data, action);
      if (action === 'export') await service.requireAction(context.var.authz, requestedKind.data, 'view');
    }
    // The path validator reports unknown kinds; valid kinds are authorized before query/body validation.
    await next();
  });
  const requireImport = requireAction('import');

  router.get(
    `${prefix}/template`,
    ...authenticated,
    requireImport,
    describeRoute({
      tags: ['Inventory'],
      summary: 'Download an inventory import template',
      operationId: 'downloadInventoryWorkbookTemplate',
      description: 'Requires Import. The worksheet headers are the fields currently allowed for import. Fill relation IDs as text; separate multiple IDs with commas.',
      responses: downloads,
    }),
    apiValidator('param', params),
    async (context) => {
      const { kind } = context.req.valid('param');
      const fields = await service.importFields(context.var.authz, kind);
      return download(context, await writeInventoryWorkbook(kind, fields), kind, '-template');
    },
  );

  router.get(
    `${prefix}/exportFields`,
    ...authenticated,
    requireAction('export'),
    describeRoute({
      tags: ['Inventory'], summary: 'List permitted Excel export columns', operationId: 'listInventoryWorkbookExportFields',
      responses: { 200: dataResponse(z.array(z.string())), ...apiErrorResponses },
    }),
    apiValidator('param', params),
    async (context) => context.json({ data: await service.exportFields(context.var.authz, context.req.valid('param').kind) }),
  );

  router.get(
    `${prefix}/export`,
    ...authenticated,
    requireAction('export'),
    describeRoute({
      tags: ['Inventory'],
      summary: 'Export matching inventory records to Excel',
      operationId: 'exportInventoryWorkbook',
      description: 'Requires Export and View. Uses the same flat and nested filters as the list. Exports matching visible records up to 5,000, with record IDs always included as text.',
      responses: downloads,
    }),
    apiValidator('param', params),
    apiValidator('query', exportQuery),
    async (context) => {
      const { kind } = context.req.valid('param');
      const { columns, ...filters } = context.req.valid('query');
      const selected = columns === undefined ? undefined : columns ? [...new Set(columns.split(','))] : [];
      const { fields, records } = await service.exportInventory(context.var.authz, kind, filters, maxWorkbookRows + 1, selected);
      return download(context, await writeInventoryWorkbook(kind, fields, records), kind);
    },
  );

  router.post(
    `${prefix}/import`,
    ...authenticated,
    requireImport,
    describeRoute({
      tags: ['Inventory'],
      summary: 'Insert inventory records from Excel',
      operationId: 'importInventoryWorkbook',
      description: 'Requires Import and Idempotency-Key. Accepts a single XLSX worksheet of up to 5,000 rows and 4 MiB; formulas and record IDs are not allowed. All rows are inserted together or none are inserted.',
      responses: {
        200: dataResponse(z.object({ count: z.int().nonnegative() })),
        ...apiErrorResponses,
        400: apiErrorResponse(400, 'Invalid workbook, input fields or operation key.'),
        409: apiErrorResponse(409, 'The operation key belongs to another request, or a record already exists.'),
        413: apiErrorResponse(413, 'The workbook request body is too large.'),
      },
    }),
    apiValidator('param', params),
    createMiddleware<RouteEnv>(async (context, next) => {
      if (!context.req.header('Idempotency-Key')) {
        throw new ApiError({
          status: 'INVALID_ARGUMENT',
          reason: 'OPERATION_KEY_REQUIRED',
          domain: 'app',
          message: 'Standard writes require an Idempotency-Key header.',
        });
      }
      await next();
    }),
    apiValidator('header', operationHeader),
    bodyLimit({
      maxSize: maxWorkbookBase64Length + 1024,
      onError: (context) => apiErrorHandler(new ApiError({
        status: 'INVALID_ARGUMENT',
        reason: 'BODY_TOO_LARGE',
        domain: 't-one',
        message: 'The workbook request exceeds the permitted upload size.',
        httpStatus: 413,
      }), context),
    }),
    apiValidator('json', upload),
    async (context) => {
      const { kind } = context.req.valid('param');
      const { base64 } = context.req.valid('json');
      const key = context.req.valid('header')['idempotency-key'];
      const access = context.var.authz;
      const principal = await protection.principal(context);
      if (!principal) {
        throw new ApiError({
          status: 'PERMISSION_DENIED',
          reason: 'PRINCIPAL_REQUIRED',
          domain: 'app',
          message: 'An authenticated principal is required.',
        });
      }
      const policy = await service.requireAction(access, kind, 'import');
      const fields = await service.importFields(access, kind);
      const policyDigest = mutationDigest({ policy, fields: [...fields].sort() });
      const result = await executeIdempotentMutation<{ count: number; policyDigest: string }>({
        connection,
        key,
        principal,
        operation: `inventory/${kind}/workbook/import`,
        input: { workbook: createHash('sha256').update(base64).digest('hex') },
        authorize: async () => {
          await service.requireAction(access, kind, 'import');
        },
        authorizeReplay: (saved) => {
          if (saved.policyDigest !== policyDigest) {
            throw new ApiError({
              status: 'PERMISSION_DENIED',
              reason: 'REPLAY_FORBIDDEN',
              domain: 'app',
              message: 'The current workbook import permissions differ from those used for this operation.',
            });
          }
        },
        execute: async (transaction) => {
          const rows = await parseInventoryWorkbook(kind, base64, fields);
          return {
            ...await service.importRows(access, kind, rows, transaction),
            policyDigest,
          };
        },
      });
      context.header('Idempotency-Replayed', String(result.replayed));
      return context.json({ data: { count: result.data.count } });
    },
  );

  return new Hono().route('/', router);
});
