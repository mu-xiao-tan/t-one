import { createContext, useContext, type ReactNode } from 'react';
import { useListData } from '#hooks/use-list-data';
import type { InventoryKind } from '../../../shared/inventory.js';
import { inventoryPath } from './model.js';

type InventoryFormFieldAction = 'view' | 'create' | 'edit' | 'batchEdit' | 'sort';
interface InventoryFieldsResult {
  readonly fields?: Readonly<Record<InventoryFormFieldAction, readonly string[]>>;
  readonly error?: unknown;
  readonly retry: () => void;
}
const FieldsContext = createContext<InventoryFieldsResult>({ retry: () => undefined });

export function InventoryFieldsProvider({ kind, children }: { readonly kind: InventoryKind; readonly children: ReactNode }) {
  const path = `${inventoryPath(kind)}/formFields`;
  const { data, error, reload } = useListData<{ readonly data: NonNullable<InventoryFieldsResult['fields']> }>(path);
  return <FieldsContext.Provider value={{ fields: error ? undefined : data?.data, error, retry: reload }}>{children}</FieldsContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components -- inventory forms share the provider's field scope.
export function useInventoryFields(): InventoryFieldsResult {
  return useContext(FieldsContext);
}
