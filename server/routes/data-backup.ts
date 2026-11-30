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
  repositoryIdempotencyToken,
} from '@nocobase/app-server/router';
import { databaseManagerToken } from '@nocobase/db';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import { basicDataMaxBytes } from '../../shared/data-backup.js';
import {
  basicDataExportPackage,
  basicDataPackage,
} from '../providers/data-backup-schema.js';
import { exportBasicData, importBasicData } from '../providers/data-backup.js';

const operationHeader = z.object({ 'idempotency-key': z.string().min(1) });
const upload = z.strictObject({ data: basicDataPackage });
type RouteEnv = AuthEnv & AuthorizationEnv;

export default defineApiRoutes((app: Application) => {
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const connection = app.container.resolve(databaseManagerToken).connection();
  const protection = app.container.resolve(repositoryIdempotencyToken);
  const router = new Hono<RouteEnv>();

  async function requireRoot(access: RouteEnv['Variables']['authz']) {
    if (access.identity.keyScope || !(await access.snapshot()).unrestricted) {
      throw new ApiError({
        status: 'PERMISSION_DENIED',
        reason: 'UNRESTRICTED_REQUIRED',
        domain: 'authorization',
        message: 'A ROOT session is required for data backup.',
      });
    }
  }
  const rootOnly = [
    auth.required(),
    authz.middleware(),
    createMiddleware<RouteEnv>(async (c, next) => {
      await requireRoot(c.var.authz);
      await next();
    }),
  ] as const;

  router.get(
    '/dataBackup/export',
    ...rootOnly,
    describeRoute({
      tags: ['Data backup'],
      operationId: 'exportBasicData',
      summary: 'Download the T-One basic-data package',
      description:
        'ROOT only. A consistent JSON snapshot of the inventory and saved expiry reminder rules, without user assignments, secrets or delivery history.',
      responses: {
        200: dataResponse(
          basicDataExportPackage,
          'Downloadable JSON; can be submitted unchanged to the import endpoint.',
        ),
        ...apiErrorResponses,
        413: apiErrorResponse(
          413,
          'The resulting package exceeds the supported download size.',
        ),
      },
    }),
    async (c) => {
      const now = new Date().toISOString();
      return c.body(await exportBasicData(connection, now), 200, {
        'Content-Type': 'application/json; charset=UTF-8',
        'Content-Disposition': `attachment; filename="t-one-basic-data-${now.replace(/[:.]/g, '-')}.json"`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      });
    },
  );

  router.post(
    '/dataBackup/import',
    ...rootOnly,
    describeRoute({
      tags: ['Data backup'],
      operationId: 'importBasicData',
      summary: 'Insert records from an T-One basic-data package',
      description:
        'ROOT only. Accepts a versioned export (up to 16 MiB). Existing records and saved reminder rules are never overwritten. Imported reminder rules are disabled. Any conflict rolls back the entire import.',
      responses: {
        200: dataResponse(
          z.object({
            count: z.int().nonnegative(),
            reminderPolicyImported: z.boolean(),
          }),
        ),
        ...apiErrorResponses,
        409: apiErrorResponse(
          409,
          'An ID or business key conflicts, the target reminder configuration blocks the import, or the operation key was used for another request.',
        ),
        413: apiErrorResponse(
          413,
          'The request exceeds the supported upload size.',
        ),
      },
    }),
    apiValidator('header', operationHeader),
    bodyLimit({
      maxSize: basicDataMaxBytes,
      onError: (c) =>
        apiErrorHandler(
          new ApiError({
            status: 'INVALID_ARGUMENT',
            reason: 'BODY_TOO_LARGE',
            domain: 't-one',
            message: 'The basic-data package is larger than 16 MiB.',
            httpStatus: 413,
          }),
          c,
        ),
    }),
    apiValidator('json', upload),
    async (c) => {
      const { data } = c.req.valid('json');
      const principal = await protection.principal(c);
      if (!principal)
        throw new ApiError({
          status: 'PERMISSION_DENIED',
          reason: 'PRINCIPAL_REQUIRED',
          domain: 'app',
          message: 'An authenticated principal is required.',
        });
      const result = await executeIdempotentMutation({
        connection,
        principal,
        key: c.req.valid('header')['idempotency-key'],
        operation: 'dataBackup/import',
        input: {
          package: createHash('sha256')
            .update(await c.req.text())
            .digest('hex'),
        },
        authorize: () => requireRoot(c.var.authz),
        authorizeReplay: () => requireRoot(c.var.authz),
        execute: (tx) => importBasicData(tx, data),
      });
      c.header('Idempotency-Replayed', String(result.replayed));
      return c.json({
        data: {
          count: result.data.count,
          // 升级前写入的 V1 回执只记录条数。
          reminderPolicyImported: result.data.reminderPolicyImported ?? false,
        },
      });
    },
  );

  return new Hono().route('/', router);
});
