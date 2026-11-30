import { authenticationToken } from '@nocobase/app-plugin-authentication/server';
import {
  authorizationToken,
  type AppAuthorization,
  type AuthorizationContext,
} from '@nocobase/app-plugin-authorization/server';
import type { Application } from '@nocobase/app-server/application';
import {
  defineHttpMiddleware,
  observeForwardedApiContext,
} from '@nocobase/app-server/router';
import {
  AuthorizationDeniedError,
  type AuthorizationCheckRequest,
  type AuthorizationDecision,
  type AuthorizationIdentity,
  type CompositeResourceConditions,
  type ResourceRef,
} from '@nocobase/authorization/core';
import { ServiceProvider } from '@nocobase/service-provider';
import type { MiddlewareHandler } from 'hono';
import { isPlatformSettingsResource } from '../../shared/settings-tiers.js';

const rootRequired: AuthorizationDecision = {
  effect: 'deny',
  reasons: [
    {
      code: 'UNRESTRICTED_REQUIRED',
      message: 'Unrestricted access is required.',
    },
  ],
};

function hasUnrestrictedAccess(
  sets: AppAuthorization['permissionSets'],
  identity: AuthorizationIdentity,
): Promise<boolean> {
  if (identity.keyScope && identity.keyScope.permissions !== null)
    return Promise.resolve(false);
  return sets
    .getEffective(identity)
    .then((effective) =>
      effective.some((set) => sets.protection(set.key)?.unrestricted),
    );
}

function protectContexts(authorization: AppAuthorization): () => void {
  // 关闭时还原原方法；调用时显式传入其调用对象。
  // eslint-disable-next-line @typescript-eslint/unbound-method
  const original = authorization.for;
  const sets = authorization.permissionSets;
  // 当前版本没有按资源否决授权的扩展点；在请求上下文集中限制平台权限，
  // 保留插件接口、自有数据权限以及 HTTP 和实时请求的原有入口。
  authorization.for = (identity) => {
    const context = original.call(authorization, identity);
    let unrestricted: Promise<boolean> | undefined;
    const isUnrestricted = () =>
      (unrestricted ??= hasUnrestrictedAccess(sets, identity));
    const platformDenied = async (resource: ResourceRef) =>
      isPlatformSettingsResource(resource) && !(await isUnrestricted());
    // Users 已限制 ROOT 角色分配，但还需要保护 ROOT 账号本身。
    const protectedUserWrite = async ({
      resource,
      action,
    }: Pick<AuthorizationCheckRequest, 'resource' | 'action'>) => {
      if (resource.type !== 'user' || resource.id === '*' || action === 'read')
        return false;
      if (await isUnrestricted()) return false;
      const principal = { type: 'user', id: resource.id };
      return hasUnrestrictedAccess(sets, {
        principal,
        subjects: [
          { type: 'authenticated', id: '*' },
          ...(await authorization.subjects.resolveFor(principal)),
        ],
      });
    };
    function authorize(
      request: Omit<AuthorizationCheckRequest, 'resource'> & {
        resource: { type: 'composite'; id: string };
      },
    ): Promise<AuthorizationDecision<CompositeResourceConditions>>;
    function authorize<TParams = undefined>(
      request: AuthorizationCheckRequest<TParams>,
    ): Promise<AuthorizationDecision>;
    async function authorize<TParams = undefined>(
      request: AuthorizationCheckRequest<TParams>,
    ): Promise<AuthorizationDecision> {
      if (await platformDenied(request.resource)) return rootRequired;
      const decision = await context.authorize<TParams>(request);
      return decision.effect === 'permit' && (await protectedUserWrite(request))
        ? rootRequired
        : decision;
    }
    return {
      ...context,
      authorize,
      can: async (request) =>
        !(await platformDenied(request.resource)) &&
        (await context.can(request)) &&
        !(await protectedUserWrite(request)),
      require: async (request) => {
        const decision = await authorize(request);
        if (decision.effect !== 'permit')
          throw new AuthorizationDeniedError(decision);
      },
      snapshot: async () => {
        const snapshot = await context.snapshot();
        if (snapshot.unrestricted) return snapshot;
        return {
          ...snapshot,
          permissions: snapshot.permissions.filter(
            ({ resource }) => !isPlatformSettingsResource(resource),
          ),
        };
      },
    };
  };
  return () => {
    authorization.for = original;
  };
}

export default class PlatformSettingsProvider extends ServiceProvider<Application> {
  readonly name = 'app/platform-settings';
  private release?: () => void;

  override async boot(): Promise<void> {
    const { container } = this.app;
    if (
      !container.has(authorizationToken) ||
      !container.has(authenticationToken)
    )
      return;
    const authorization = container.resolve(authorizationToken);
    this.release = protectContexts(authorization);
  }

  override async shutdown(): Promise<void> {
    this.release?.();
  }
}

// 原生角色接口按操作授权；这里追加目标角色检查，保留原有校验和审计。
export const rootPermissionSetMiddleware = defineHttpMiddleware<Application>({
  name: 'root-permission-set-writes',
  register(router, { container }) {
    if (
      !container.has(authorizationToken) ||
      !container.has(authenticationToken)
    )
      return;
    const sets = container.resolve(authorizationToken).permissionSets;
    const protect: MiddlewareHandler = async (context, next) => {
      const { method } = context.req;
      if (method !== 'POST' && method !== 'PATCH' && method !== 'DELETE')
        return next();
      observeForwardedApiContext(context, (child) => {
        // 使用原生路由已经认证的上下文和解码后的角色键。
        const { authorization } = child.env as {
          authorization: AuthorizationContext;
        };
        const require = authorization.require.bind(authorization);
        authorization.require = async (request) => {
          await require(request);
          if (
            request.resource.type !== 'settings' ||
            request.resource.id !== 'authorization.permission-sets' ||
            !['assign', 'update', 'delete'].includes(request.action)
          )
            return;
          const key = child.req.param('key');
          if (!key) return;
          const protection = sets.protection(key);
          // 数据库可能以不区分大小写的方式查找角色。
          const canonical = protection ? key : (await sets.get(key))?.key;
          if (
            canonical &&
            sets.protection(canonical)?.unrestricted &&
            !(await hasUnrestrictedAccess(sets, authorization.identity))
          )
            throw new AuthorizationDeniedError(rootRequired);
        };
      });
      await next();
    };
    router.use('/authorization/permissionSets/*', protect);
  },
});
