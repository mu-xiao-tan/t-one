import { createContext, useContext } from 'react';
import type { InventoryKind } from '../../../shared/inventory.js';

export type InventoryTotals = Readonly<Partial<Record<InventoryKind, number>>>;
export const emptyInventoryTotals: InventoryTotals = {};
export const InventoryTotalsContext = createContext(emptyInventoryTotals);

export function useInventoryTotals(): InventoryTotals {
  return useContext(InventoryTotalsContext);
}
