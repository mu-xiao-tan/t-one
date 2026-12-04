import { useUserPreference, useUserPreferenceStore } from '@nocobase/app-plugin-users/client/preferences';
import { z } from 'zod';

const preferenceKey = 'host-agents.charts';
// 个人偏好单个值最多 4 KiB；24 条仅保存固定长度 ID、指标和时间范围。
export const chartLimit = 24;
const chartSchema = z.object({
  id: z.uuid(), serverId: z.uuid(), metric: z.enum(['cpu', 'memory', 'disk']), days: z.literal([1, 7, 30]),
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
