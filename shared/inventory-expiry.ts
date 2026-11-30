export const inventoryExpiryStates = ['upcoming', 'today', 'expired'] as const;
export type InventoryExpiryState = (typeof inventoryExpiryStates)[number];
export const inventoryExpiryWindowDays = 30;
export const inventoryExpiryInboxKind = 'infraBook.inventoryExpiry';

const dayMs = 86_400_000;

export function inventoryExpiryBounds(now = new Date()) {
  const today = now.toISOString().slice(0, 10);
  const through = new Date(Date.parse(today) + inventoryExpiryWindowDays * dayMs).toISOString().slice(0, 10);
  return { today, through };
}

export function inventoryExpiry(value: unknown, today: string): { state: InventoryExpiryState; days: number } | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return;
  const days = (Date.parse(value) - Date.parse(today)) / dayMs;
  if (!Number.isFinite(days) || days > inventoryExpiryWindowDays) return;
  return { state: days < 0 ? 'expired' : days === 0 ? 'today' : 'upcoming', days };
}
