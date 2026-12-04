import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useListData } from '#hooks/use-list-data';
import { inventoryPath } from '../inventory/model.js';
import { hostAgentApi, useAgentRefresh, type WithData } from './model.js';

export interface BoundServer {
  readonly id: string;
  readonly name: string | null;
  readonly os: string | null;
}

export function useBoundServers(active: boolean) {
  const identity = useAuthorizationRevision();
  const path = `${hostAgentApi}/boundServers`;
  const read = useListData<WithData<readonly BoundServer[]>>(path, { identity, active, scopes: [hostAgentApi, inventoryPath('servers')] });
  useAgentRefresh(active && !read.error, read.reload, 30_000);
  return { ...read, path, servers: read.error ? undefined : read.data?.data };
}
