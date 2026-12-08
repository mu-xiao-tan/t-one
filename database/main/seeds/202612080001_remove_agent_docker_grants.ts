import { randomUUID } from 'node:crypto';
import type { PermissionGrant } from '@nocobase/authorization/core';
import { defineSeed } from '@nocobase/db';

export default defineSeed({
  name: '202612080001_remove_agent_docker_grants',
  transaction: true,
  async run({ query }) {
    const rows = await query
      .selectFrom('authorizationPermissionSets')
      .select(['id', 'grants'])
      .execute<{ id: string; grants: string | PermissionGrant[] }>();

    // 仅撤销已经下线的复合资源授权，避免旧权限集无法通过启动校验。
    for (const { id, grants: stored } of rows) {
      let grants: string | PermissionGrant[] = stored;
      while (typeof grants === 'string') grants = JSON.parse(grants) as typeof grants | PermissionGrant[];
      const remaining = grants.filter(({ resource }) =>
        resource.type !== 'composite' || resource.id !== 'infraBook.agentDocker',
      );
      if (remaining.length === grants.length) continue;
      await query.updateTable('authorizationPermissionSets')
        .set({ grants: JSON.stringify(remaining), revision: randomUUID(), updatedAt: new Date() })
        .where('id', '=', id)
        .execute();
    }
  },
});
