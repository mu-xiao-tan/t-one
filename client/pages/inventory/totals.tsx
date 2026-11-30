import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import type { ReactNode } from 'react';
import { useListData } from '#hooks/use-list-data';
import {
  emptyInventoryTotals,
  InventoryTotalsContext,
  type InventoryTotals,
} from './totals-context.js';

export function InventoryTotalsProvider({
  children,
  enabled,
}: {
  readonly children: ReactNode;
  readonly enabled: boolean;
}) {
  const identity = useAuthorizationRevision();
  const { data, error } = useListData<{ data: InventoryTotals }>(
    'inventoryTotals',
    {
      active: enabled,
      identity,
      scopes: ['inventory'],
    },
  );
  return (
    <InventoryTotalsContext
      value={
        enabled && !error
          ? (data?.data ?? emptyInventoryTotals)
          : emptyInventoryTotals
      }
    >
      {children}
    </InventoryTotalsContext>
  );
}
