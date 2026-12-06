import { z } from 'zod';

const hours = [1, 3, 6, 12] as const;
const days = [1, 5, 7, 10, 15, 30, 365] as const;
const hourMs = 3_600_000;
export const dayMs = 24 * hourMs;
export const maxMonitoringSpan = 365 * dayMs;
const maxTimestamp = Date.UTC(10_000, 0, 1) - 1;
export const monitoringPresets = [...hours.map((hour) => hour / 24), ...days] as const;

export type MonitoringRange = number | readonly [from: number, to: number];
export type MonitoringWindow = { readonly windowStart: number; readonly windowEnd: number };

export function validMonitoringSpan(from: number, to: number) {
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && from >= 0 && to <= maxTimestamp && to > from && to - from <= maxMonitoringSpan;
}

export function monitoringRangeQuery(range: MonitoringRange) {
  return new URLSearchParams(typeof range === 'number'
    ? range < 1 ? { hours: String(range * 24) } : { days: String(range) }
    : { from: new Date(range[0]).toISOString(), to: new Date(range[1]).toISOString() });
}

const iso = z.iso.datetime({ offset: true }).optional();
export const monitoringWindowQuery = z.object({
  days: z.enum(['1', '5', '7', '10', '15', '30', '365']).optional(),
  hours: z.enum(['1', '3', '6', '12']).optional(),
  from: iso,
  to: iso,
}).refine(({ days, hours, from, to }) => {
  if (from !== undefined || to !== undefined) return !days && !hours && from !== undefined && to !== undefined && validMonitoringSpan(Date.parse(from), Date.parse(to));
  return !(days && hours);
}, { message: 'Choose one duration or an increasing start and end date no more than 365 days apart.', path: ['from'] });

export function resolveMonitoringWindow(query: z.output<typeof monitoringWindowQuery>, now: number): MonitoringWindow {
  if (query.from && query.to) return { windowStart: Date.parse(query.from), windowEnd: Date.parse(query.to) };
  const duration = query.hours ? Number(query.hours) * hourMs : Number(query.days ?? 1) * dayMs;
  return { windowStart: now - duration, windowEnd: now };
}
