export const maintenanceResults = ['success', 'failure', 'uncertain'] as const;
export type MaintenanceResult = (typeof maintenanceResults)[number];

export interface MaintenanceInput {
  readonly performedAt: string;
  readonly summary: string;
  readonly notes: string | null;
  readonly result: MaintenanceResult;
}

export interface MaintenanceRecord extends Omit<MaintenanceInput, 'result'> {
  readonly id: string;
  readonly result: MaintenanceResult | null;
  readonly registrar: { readonly name: string | null } | null;
  readonly registeredAt: string | null;
}
