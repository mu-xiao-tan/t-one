import { randomUUID } from 'node:crypto';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed } from '@nocobase/db';

export default defineSeed({
  name: '202611300003_remove_service_provider_batch_grants',
  transaction: true,
  async run({ query }) {
    const rows = await query
      .selectFrom('authorizationPermissionSets')
      .select(['id', 'grants'])
      .execute<{ id: string; grants: string | PermissionGrant[] }>();

    // 旧角色可以保留所有其他权限和范围，只清理已下线的服务商操作。
    for (const row of rows) {
      const grants = typeof row.grants === 'string'
        ? (JSON.parse(row.grants) as PermissionGrant[])
        : row.grants;
      let changed = false;
      const remaining = grants.flatMap((grant) => {
        if (grant.resource.type !== 'composite' || grant.resource.id !== 'infraBook.serviceProviders') return [grant];
        const actions = grant.actions.filter(({ action }) => action !== 'batchEdit');
        if (actions.length === grant.actions.length) return [grant];
        changed = true;
        return actions.length ? [{ ...grant, actions }] : [];
      });
      if (!changed) continue;
      await query
        .updateTable('authorizationPermissionSets')
        .set({ grants: JSON.stringify(remaining), revision: randomUUID(), updatedAt: new Date() })
        .where('id', '=', row.id)
        .execute();
    }
  },
});
