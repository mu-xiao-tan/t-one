import {
  encodeAuthorizationTitle,
  type PermissionGrant,
} from '@nocobase/authorization/core';
import { definePermissionSet } from '@nocobase/authorization/permission-sets';
import { defineSeed } from '@nocobase/db';

// 数据库任务可直接加载源文件；安装时不依赖应用运行时模块。
const page: PermissionGrant = {
  resource: { type: 'page', id: 'infraBook.serviceProviders' },
  actions: [{ action: 'access' }],
};

function providerGrant(actions: readonly string[]): PermissionGrant {
  return {
    resource: { type: 'composite', id: 'infraBook.serviceProviders' },
    actions: actions.map((action) => ({
      action,
      policy: { type: 'composite', scopes: { providers: 'allRecords' } },
    })),
  };
}

const roles = [
  definePermissionSet('service-providers-reader')
    .title({ key: 'serviceProviders.roles.reader', ns: 't-one' })
    .grant(page)
    .grant(providerGrant(['view']))
    .build(),
  definePermissionSet('service-providers-maintainer')
    .title({ key: 'serviceProviders.roles.maintainer', ns: 't-one' })
    .grant(page)
    .grant(providerGrant(['view', 'create', 'edit']))
    .build(),
];

export default defineSeed({
  name: '202611290002_seed_service_provider_roles',
  async run({ query }) {
    const now = new Date();
    for (const role of roles) {
      // 不覆盖管理员已有的角色配置，也不写入任何用户分配。
      if (
        await query
          .selectFrom('authorizationPermissionSets')
          .select('id')
          .where('key', '=', role.key)
          .executeTakeFirst()
      ) {
        continue;
      }
      await query
        .insertInto('authorizationPermissionSets')
        .values({
          id: role.key,
          key: role.key,
          title: encodeAuthorizationTitle(role.title),
          grants: JSON.stringify(role.grants),
          createdAt: now,
          updatedAt: now,
        })
        .execute();
    }
  },
});
