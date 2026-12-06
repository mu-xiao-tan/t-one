import { useUserPreference, useUserPreferenceStore } from '@nocobase/app-plugin-users/client/preferences';
import { z } from 'zod';
import { monitoringMetricKeys, monitoringRanges } from './monitoring-model.js';
import { telemetryKeySchema } from './telemetry-sources.js';

const preferenceKey = 'host-agents.charts';
// The 4 KiB preference budget fits 24 charts with bounded source keys; do not persist display labels.
export const chartLimit = 24;
const chartSchema = z.object({
  id: z.uuid(), serverId: z.uuid(), metric: z.union([z.enum(monitoringMetricKeys), telemetryKeySchema]), days: z.literal(monitoringRanges),
});
export type AgentChart = z.infer<typeof chartSchema>;
const noCharts: readonly AgentChart[] = [];
const parse = (value: unknown): readonly AgentChart[] | undefined => {
  const result = z.array(chartSchema).max(chartLimit).safeParse(value);
  if (result.success && new Set(result.data.map(({ id }) => id)).size === result.data.length) return result.data;
};

export function useAgentCharts() {
  const [charts, , state] = useUserPreference(preferenceKey, { defaultValue: noCharts, parse });
  const store = useUserPreferenceStore();
  return {
    charts, loaded: state.loaded && store !== null,
    change: async (update: (current: readonly AgentChart[]) => readonly AgentChart[]) => {
      if (!store?.loaded) throw new Error('User preferences are not loaded.');
      const next = update(parse(store.get(preferenceKey)) ?? noCharts);
      if (!parse(next)) throw new Error('Invalid Agent chart preferences.');
      await store.set(preferenceKey, next);
    },
  };
}
