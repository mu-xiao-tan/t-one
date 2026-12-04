import { isIP } from 'node:net';
import { z } from 'zod';

const percent = z.number().min(0).max(100).nullable();
const resource = z.strictObject({ cpuPercent: percent, memoryPercent: percent, rootDiskPercent: percent });
const epoch = z.number().int().min(0).max(8_640_000_000_000_000);
const revision = z.number().int().min(0).max(2_147_483_647);
const processName = z.string().min(1).max(64).refine((name) => Buffer.byteLength(name) <= 64 && name.trim() === name && !/[\p{Cc}]/u.test(name));
const unique = <T,>(items: readonly T[]) => new Set(items).size === items.length;

function validProbe(value: string) {
  if (!value.startsWith('https://') || /[\s\\?#]/u.test(value)) return false;
  try {
    const { hostname, port, username, password } = new URL(value);
    const authority = value.slice(8).split('/')[0];
    return !authority.includes('@') && !port && !username && !password && !isIP(hostname) &&
      /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/iu.test(hostname) &&
      !/\.(?:local|localhost|internal|test|invalid|example|onion|arpa)$/iu.test(hostname);
  } catch { return false; }
}

const probeUrl = z.string().max(240).refine(validProbe);
const options = {
  processNames: z.array(processName).max(16).refine(unique),
  probeUrls: z.array(probeUrl).max(4).refine(unique),
  thresholds: z.strictObject({ cpu: percent, memory: percent, disk: percent }),
  notify: z.boolean(),
};
export const monitoringPolicy = z.strictObject({ revision, ...options });
export const monitoringInput = z.strictObject({ expectedRevision: revision, ...options });
export type MonitoringPolicy = z.infer<typeof monitoringPolicy>;
export type MonitoringInput = z.infer<typeof monitoringInput>;
export const defaultMonitoringPolicy: MonitoringPolicy = {
  revision: 0, processNames: [], probeUrls: [], thresholds: { cpu: null, memory: null, disk: null }, notify: false,
};

export const monitoringMinute = 60_000;
export const monitoringDay = 24 * 60 * monitoringMinute;
export const monitoringFreshMs = 3 * monitoringMinute;
const processRow = z.strictObject({ pid: z.number().int().positive().max(2_147_483_647), name: processName, cpuPercent: percent, rssBytes: z.number().int().nonnegative() });
const sample = resource.extend({ at: epoch.refine((at) => at % monitoringMinute === 0) });
const probeResult = z.strictObject({ url: probeUrl, status: z.number().int().min(100).max(599).nullable(), durationMs: z.number().int().min(0).max(60_000).nullable(), error: z.enum(['unreachable', 'blocked']).nullable() }).refine(({ status, durationMs, error }) =>
  error === null ? status !== null && durationMs !== null : status === null);
const live = z.strictObject({
  at: epoch, revision,
  resources: resource.nullable(),
  processes: z.strictObject({ complete: z.boolean(), cpu: z.array(processRow).max(5), memory: z.array(processRow).max(5),
    tracked: z.array(z.strictObject({ name: processName, state: z.enum(['running', 'stopped', 'unknown']) })).max(16).refine((rows) => unique(rows.map(({ name }) => name))) }),
  probes: z.array(probeResult).max(4).refine((rows) => unique(rows.map(({ url }) => url))),
});
export const monitoringBatch = z.strictObject({ id: z.uuid(), samples: z.array(sample).max(30).refine((rows) => unique(rows.map(({ at }) => at))), live: live.optional() })
  .refine((batch) => batch.samples.length > 0 || batch.live !== undefined);
export type MonitoringBatch = z.infer<typeof monitoringBatch>;
export type MonitoringSample = z.infer<typeof sample>;
export type MonitoringLive = z.infer<typeof live>;

const metric = z.object({ avg: z.number(), min: z.number(), max: z.number(), count: z.number().int().positive() }).nullable();
export const monitoringQuery = z.object({ days: z.enum(['1', '7', '30']).default('1') });
export const monitoringResponse = z.object({
  policy: monitoringPolicy,
  windowEnd: epoch,
  live: live.extend({ receivedAt: epoch, stale: z.boolean() }).nullable(),
  historical: z.array(z.object({ at: epoch, spanSeconds: z.number().int(), cpu: metric, memory: metric, disk: metric })),
  events: z.array(z.object({ id: z.uuid(), key: z.string(), state: z.enum(['fault', 'recovered']), at: epoch })),
});
