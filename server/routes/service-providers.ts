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
  apiErrorResponse,
  apiErrorResponses,
  apiValidator,
  dataResponse,
  defineApiRoutes,
  describeRoute,
  executeIdempotentMutation,
  listResponse,
  mutationDigest,
  repositoryIdempotencyToken,
} from '@nocobase/app-server/router';
import { databaseManagerToken, type RepositoryPolicy } from '@nocobase/db';
import { getRequestLocale, getRequestTranslator } from '@nocobase/i18n/server';
import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { z } from 'zod';
import {
  serviceProviderCollection,
  serviceProviderResource,
} from '../providers/service-provider-permissions.js';
import {
  findServiceProvider,
  listServiceProviders,
  saveServiceProvider,
  ServiceProviderNameTaken,
  serviceProviderStore,
  type ServiceProviderInput,
  type ServiceProviderRecord,
} from '../providers/service-providers.js';
import {
  serviceProviderInput,
  serviceProviderParams,
  serviceProviderQuery,
  serviceProviderResponse,
} from './schemas.js';

const resource = { type: 'composite', id: serviceProviderResource } as const;
const tags = ['ServiceProviders'];
const appDomain = 't-one';
const operationHeader = z.object({
  'idempotency-key': z.string().meta({
    description:
      'Operation key: Unix milliseconds followed by a dot and a UUID v4.',
  }),
});
const actionPolicy = {
  view: 'read',
  create: 'create',
  edit: 'update',
} as const;
type Action = keyof typeof actionPolicy;
type RouteEnv = AuthEnv &
  AuthorizationEnv & { Variables: { providerPolicy: RepositoryPolicy } };

function assertActionPolicy(
  policy: RepositoryPolicy | undefined,
  action: Action,
): asserts policy is RepositoryPolicy {
  if (!policy?.read || !policy[actionPolicy[action]]) {
    throw new ApiError({
      status: 'PERMISSION_DENIED',
      reason: 'AUTHORIZATION_DENIED',
      domain: 'authorization',
      message: 'This service provider operation is not permitted.',
    });
  }
}

function requireAction(action: Action) {
  return createMiddleware<RouteEnv>(async (context, next) => {
    const decision = await context.var.authz.authorize({ resource, action });
    const policy =
      decision.effect === 'deny'
        ? undefined
        : decision.conditions?.database?.[serviceProviderCollection];
    assertActionPolicy(policy, action);
    context.set('providerPolicy', policy);
    await next();
  });
}

const requireOperationKey = createMiddleware<RouteEnv>(
  async (context, next) => {
    if (!context.req.header('Idempotency-Key')) {
      throw new ApiError({
        status: 'INVALID_ARGUMENT',
        reason: 'OPERATION_KEY_REQUIRED',
        domain: 'app',
        message: 'Standard writes require an Idempotency-Key header.',
      });
    }
    await next();
  },
);

function providerError(
  context: Context,
  error: 'notFound' | 'nameTaken',
  cause?: unknown,
) {
  const duplicate = error === 'nameTaken';
  const message = duplicate
    ? 'A service provider with this name already exists.'
    : 'The service provider was not found.';
  const locale = getRequestLocale(context);
  const localizedMessage = locale
    ? {
        locale,
        message: getRequestTranslator(
          context,
          appDomain,
        )(`serviceProviders.errors.${error}`),
      }
    : undefined;
  return new ApiError({
    status: duplicate ? 'ALREADY_EXISTS' : 'NOT_FOUND',
    reason: duplicate
      ? 'SERVICE_PROVIDER_NAME_TAKEN'
      : 'SERVICE_PROVIDER_NOT_FOUND',
    domain: appDomain,
    message,
    localizedMessage,
    ...(duplicate
      ? {
          fieldViolations: [
            {
              field: 'name',
              description: localizedMessage?.message ?? message,
            },
          ],
        }
      : {}),
    cause,
  });
}

const writeErrors = {
  ...apiErrorResponses,
  '400': apiErrorResponse(
    400,
    'Invalid input or a missing, invalid, future, or expired operation key.',
  ),
  '409': apiErrorResponse(
    409,
    'The service provider name is already in use, or the key belongs to a different request.',
  ),
};

export default defineApiRoutes((app: Application) => {
  const auth = app.container.resolve(authenticationToken);
  const authz = app.container.resolve(authorizationToken);
  const connection = app.container.resolve(databaseManagerToken).connection();
  const protection = app.container.resolve(repositoryIdempotencyToken);
  const router = new Hono<RouteEnv>();

  const authenticated = [auth.required(), authz.middleware()] as const;
  const view = requireAction('view');

  async function save(
    context: Context<RouteEnv>,
    key: string,
    input: ServiceProviderInput,
    id?: string,
  ) {
    const policy = context.var.providerPolicy;
    const providers = serviceProviderStore(connection, policy);
    const policyDigest = mutationDigest(providers.explainPolicy());
    const principal = await protection.principal(context);
    if (!principal) {
      throw new ApiError({
        status: 'PERMISSION_DENIED',
        reason: 'PRINCIPAL_REQUIRED',
        domain: 'app',
        message: 'An authenticated principal is required.',
      });
    }

    try {
      const result = await executeIdempotentMutation<{
        policyDigest: string;
        record: ServiceProviderRecord;
      }>({
        connection,
        key,
        principal,
        operation:
          id === undefined
            ? 'serviceProviders/create'
            : `serviceProviders/edit/${id}`,
        input,
        // 使用本次请求已解析的权限；首次提交和重放都在查回执前检查。
        authorize: () =>
          assertActionPolicy(policy, id === undefined ? 'create' : 'edit'),
        authorizeReplay: async (saved) => {
          const current =
            saved.policyDigest === policyDigest
              ? await findServiceProvider(providers, saved.record.id)
              : undefined;
          if (
            !current ||
            mutationDigest(current) !== mutationDigest(saved.record)
          ) {
            throw new ApiError({
              status: 'PERMISSION_DENIED',
              reason: 'REPLAY_FORBIDDEN',
              domain: 'app',
              message:
                'The original service provider result is no longer visible.',
            });
          }
        },
        execute: async (transaction) => {
          const record = await saveServiceProvider(
            serviceProviderStore(transaction, policy),
            input,
            id,
          );
          if (!record) throw providerError(context, 'notFound');
          return { policyDigest, record };
        },
      });
      context.header('Idempotency-Replayed', String(result.replayed));
      return { data: result.data.record };
    } catch (error) {
      if (!(error instanceof ServiceProviderNameTaken)) throw error;
      throw providerError(context, 'nameTaken', error);
    }
  }

  router.get(
    '/serviceProviders',
    ...authenticated,
    view,
    describeRoute({
      tags,
      summary: 'List service providers',
      operationId: 'listServiceProviders',
      description:
        'Requires View. Search matches substrings in names and websites.',
      responses: {
        '200': listResponse(
          serviceProviderResponse,
          z.object({
            page: z.int().positive(),
            pageSize: z.int().positive(),
            total: z.int().nonnegative(),
          }),
        ),
        ...apiErrorResponses,
      },
    }),
    apiValidator('query', serviceProviderQuery),
    async (context) =>
      context.json(
        await listServiceProviders(
          serviceProviderStore(connection, context.var.providerPolicy),
          context.req.valid('query'),
        ),
      ),
  );

  router.get(
    '/serviceProviders/:id',
    ...authenticated,
    view,
    describeRoute({
      tags,
      summary: 'Get a service provider',
      operationId: 'getServiceProvider',
      description: 'Requires View and visibility of the service provider.',
      responses: {
        '200': dataResponse(serviceProviderResponse),
        ...apiErrorResponses,
        '404': apiErrorResponse(404),
      },
    }),
    apiValidator('param', serviceProviderParams),
    async (context) => {
      const data = await findServiceProvider(
        serviceProviderStore(connection, context.var.providerPolicy),
        context.req.valid('param').id,
      );
      if (!data) throw providerError(context, 'notFound');
      return context.json({ data });
    },
  );

  router.post(
    '/serviceProviders',
    ...authenticated,
    requireAction('create'),
    describeRoute({
      tags,
      summary: 'Create a service provider',
      operationId: 'createServiceProvider',
      description: 'Requires the Create permission and a signed-in session.',
      responses: {
        '201': dataResponse(serviceProviderResponse),
        ...writeErrors,
        '404': apiErrorResponse(
          404,
          'The resulting service provider is outside the current scope.',
        ),
      },
    }),
    requireOperationKey,
    apiValidator('header', operationHeader),
    apiValidator('json', serviceProviderInput),
    async (context) =>
      context.json(
        await save(
          context,
          context.req.valid('header')['idempotency-key'],
          context.req.valid('json'),
        ),
        201,
      ),
  );

  router.patch(
    '/serviceProviders/:id',
    ...authenticated,
    requireAction('edit'),
    describeRoute({
      tags,
      summary: 'Edit a service provider',
      operationId: 'editServiceProvider',
      description:
        'Requires the Edit permission, visibility of the service provider, and a signed-in session.',
      responses: {
        '200': dataResponse(serviceProviderResponse),
        ...writeErrors,
        '404': apiErrorResponse(404),
      },
    }),
    requireOperationKey,
    apiValidator('header', operationHeader),
    apiValidator('param', serviceProviderParams),
    apiValidator('json', serviceProviderInput),
    async (context) =>
      context.json(
        await save(
          context,
          context.req.valid('header')['idempotency-key'],
          context.req.valid('json'),
          context.req.valid('param').id,
        ),
      ),
  );

  return new Hono().route('/', router);
});
