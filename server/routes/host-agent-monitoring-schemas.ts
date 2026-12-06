import { isIP } from 'node:net';
import { z } from 'zod';
import { hostVolumeTotalKey } from '../../shared/host-volume-capacity.js';
import { monitoringWindowQuery } from '../../shared/monitoring-window.js';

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
const trackedResources = z.array(processName).max(16).refine(unique);
export const monitoringPolicy = z.strictObject({ revision, ...options, telemetryVersion: z.literal(1).optional(),
  sampleIntervalSeconds: z.number().int().min(5).max(60).refine((value) => 86_400 % value === 0).optional(),
  trackedResources: trackedResources.optional(),
});
export const monitoringInput = z.strictObject({ expectedRevision: revision, ...options, trackedResources: trackedResources.optional() });
export type MonitoringPolicy = z.infer<typeof monitoringPolicy>;
export type MonitoringInput = z.infer<typeof monitoringInput>;
export const defaultMonitoringPolicy: MonitoringPolicy = {
  revision: 0, processNames: [], probeUrls: [], thresholds: { cpu: null, memory: null, disk: null }, notify: false,
};

export const monitoringTelemetryVersion = 1;

const dimensionId = z.string().regex(/^[0-9a-f]{16}$/u);
const dimension = { id: dimensionId, name: z.string().min(1).max(96).refine((name) => Buffer.byteLength(name) <= 96 && !/[\p{Cc}]/u.test(name)) };
const bytes = z.number().int().nonnegative();
const rate = z.number().nonnegative().max(1e18).nullable();
const link = z.number().int().positive().nullable();
const load = z.number().nonnegative().max(1_000_000);
const dimensions = <T extends { id: string },>(rows: readonly T[]) => unique(rows.map(({ id }) => id));
const telemetry = z.strictObject({
  load: z.strictObject({ one: load, five: load, fifteen: load }).nullable(),
  volumes: z.array(z.strictObject({ ...dimension, totalBytes: bytes.positive(), usedBytes: bytes })
    .refine(({ usedBytes, totalBytes }) => usedBytes <= totalBytes)).max(8).refine(dimensions),
  interfaces: z.array(z.strictObject({ ...dimension, rxBytes: bytes.nullable(), txBytes: bytes.nullable(),
    rxBytesPerSecond: rate, txBytesPerSecond: rate, rxLinkBitsPerSecond: link, txLinkBitsPerSecond: link })).max(8).refine(dimensions),
  diskIo: z.array(z.strictObject({ ...dimension, readBytesPerSecond: rate, writeBytesPerSecond: rate })).max(8).refine(dimensions),
});
export type MonitoringTelemetry = z.infer<typeof telemetry>;
export const monitoringMinute = 60_000;
export const monitoringDay = 24 * 60 * monitoringMinute;
export const monitoringFreshMs = 3 * monitoringMinute;
const processRow = z.strictObject({ pid: z.number().int().positive().max(2_147_483_647), name: processName, cpuPercent: percent, rssBytes: z.number().int().nonnegative() });
const sample = resource.extend({ at: epoch.refine((at) => at % monitoringMinute === 0), telemetry: telemetry.optional() });
const secondsSample = resource.extend({ at: epoch, telemetry: telemetry.optional(),
  spanSeconds: z.number().int().min(5).max(60).refine((value) => 86_400 % value === 0),
  processCount: z.number().int().min(0).max(65_536).nullable().optional(),
  processResources: z.array(z.strictObject({ name: processName, cpuPercent: percent, rssBytes: bytes.nullable() }))
    .max(16).refine((rows) => unique(rows.map(({ name }) => name))).optional(),
}).refine(({ at, spanSeconds }) => at % (1_000 * spanSeconds) === 0);
const probeResult = z.strictObject({ url: probeUrl, status: z.number().int().min(100).max(599).nullable(), durationMs: z.number().int().min(0).max(60_000).nullable(), error: z.enum(['unreachable', 'blocked']).nullable() }).refine(({ status, durationMs, error }) =>
  error === null ? status !== null && durationMs !== null : status === null);
const live = z.strictObject({
  at: epoch, revision,
  resources: resource.nullable(),
  processes: z.strictObject({ complete: z.boolean(), cpu: z.array(processRow).max(5), memory: z.array(processRow).max(5),
    tracked: z.array(z.strictObject({ name: processName, state: z.enum(['running', 'stopped', 'unknown']) })).max(16).refine((rows) => unique(rows.map(({ name }) => name))) }),
  probes: z.array(probeResult).max(4).refine((rows) => unique(rows.map(({ url }) => url))),
  telemetry: telemetry.optional(),
});
export const monitoringBatch = z.union([
  z.strictObject({ id: z.uuid(), samples: z.array(sample).max(30).refine((rows) => unique(rows.map(({ at }) => at))), live: live.optional() })
    .refine((batch) => batch.samples.length > 0 || batch.live !== undefined),
  z.strictObject({ id: z.uuid(), format: z.literal('seconds'), samples: z.array(secondsSample).min(1).max(30)
    .refine((rows) => unique(rows.map(({ at }) => at))) }),
]);
export type MonitoringSecondsSample = z.infer<typeof secondsSample>;
export type MonitoringBatch = z.infer<typeof monitoringBatch>;
export type MonitoringSample = z.infer<typeof sample>;
export type MonitoringLive = z.infer<typeof live>;

const metric = z.object({ avg: z.number(), min: z.number(), max: z.number(), count: z.number().int().positive() }).nullable();
const telemetrySelection = z.union([z.literal(hostVolumeTotalKey), z.string().regex(/^(?:catalog|load|processCount|(?:volume|network|disk|process):[0-9a-f]{16})$/u)]);
export const monitoringTelemetryChoiceLimit = 26;
export const monitoringQuery = monitoringWindowQuery.safeExtend({ telemetry: telemetrySelection.optional() });
export const monitoringResponse = z.object({
  policy: monitoringPolicy,
  serverNow: epoch,
  windowStart: epoch,
  windowEnd: epoch,
  os: z.enum(['linux', 'windows']).optional(),
  live: live.extend({ receivedAt: epoch, stale: z.boolean() }).nullable(),
  historical: z.array(z.object({ at: epoch, spanSeconds: z.number().int(), cpu: metric, memory: metric, disk: metric })),
  telemetryHistory: z.object({
    choices: z.array(z.object({ key: telemetrySelection, name: z.string() })).max(43),
    points: z.array(z.object({ at: epoch, spanSeconds: z.number().int(), metrics: z.array(metric).max(6) })),
  }).optional(),
  events: z.array(z.object({ id: z.uuid(), key: z.string(), state: z.enum(['fault', 'recovered']), at: epoch })),
});
