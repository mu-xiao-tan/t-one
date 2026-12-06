import { z } from 'zod';
import { agentUpdateVersionPattern } from '../../shared/host-agent-update.js';
import { deviceResults } from '../providers/host-agent-lifecycles.js';
import { inventoryProfile } from '../providers/host-agent-inventory.js';
import {
  invitePattern, maxConfigRevision, reportedVersionPattern, states,
} from '../providers/host-agent-state.js';
import { inventoryIdPattern } from '../providers/inventory-validation.js';
import { monitoringPolicy } from './host-agent-monitoring-schemas.js';

const id = z.string().regex(inventoryIdPattern);
const intervalSeconds = z.number().int().min(5).max(3600);
const revision = z.number().int().min(0).max(maxConfigRevision);
const timestamp = z.iso.datetime();
const updateVersion = z.string().max(64).regex(agentUpdateVersionPattern);
const reportedVersion = z.string().max(64).regex(reportedVersionPattern);

export const serverParams = z.object({ serverId: id });
export const summaryQuery = z.object({
  serverIds: z.string().max(3_699)
    .refine((value) => value.split(',').every((item) => inventoryIdPattern.test(item)))
    .meta({ description: 'A comma-separated list of at most 100 server IDs.' }),
});
export const historyQuery = z.object({
  page: z.coerce.number().int().min(1).max(1_000_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});
export const emptyInput = z.strictObject({});
export const inviteInput = z.strictObject({ token: z.string().max(47).regex(invitePattern) });
const resourcePercent = z.number().min(0).max(100).nullable();
const resourceSnapshot = z.strictObject({
  cpuPercent: resourcePercent, memoryPercent: resourcePercent, rootDiskPercent: resourcePercent,
});
const heartbeatFields = { version: reportedVersion, arch: z.literal('amd64'), appliedRevision: revision, intervalSeconds, inventoryProfile: inventoryProfile.optional(), previewUpdates: z.boolean().optional(), monitoringSeconds: z.literal(true).optional() };
export const heartbeatInput = z.discriminatedUnion('os', [
  z.strictObject({
    ...heartbeatFields, os: z.literal('linux'), build: z.literal('standard'),
    resourceSnapshot: resourceSnapshot.refine(({ cpuPercent, memoryPercent, rootDiskPercent }) =>
      cpuPercent !== null || memoryPercent !== null || rootDiskPercent !== null,
    ).optional(),
  }),
  z.strictObject({ ...heartbeatFields, os: z.literal('windows'), build: z.enum(['standard', 'compat']) }),
]);
export const resultInput = z.strictObject({
  id, version: updateVersion, status: z.enum(deviceResults), message: z.string().max(1024).optional(),
});
export const configureInput = z.strictObject({ intervalSeconds: intervalSeconds.nullable(), expectedRevision: revision });
export const assignInput = z.union([z.strictObject({ version: updateVersion.nullable() }), z.strictObject({ follow: z.literal(true) })]);
export const waveInput = z.strictObject({ serverIds: z.array(id).min(1).max(50), version: updateVersion.nullable() });
export const waveResponse = z.object({ waveId: id, serverIds: z.array(id) });
export const fleetWaveQuery = z.object({ channel: z.enum(['stable', 'preview']) });
const fleetMember = z.strictObject({ serverId: id, bindingId: id });
export const fleetWaveInput = z.strictObject({ version: updateVersion, members: z.array(fleetMember).min(1).max(1_000)
  .refine((items) => new Set(items.map(({ serverId }) => serverId)).size === items.length) });
export const fleetWavePreview = z.array(z.object({ serverId: id, name: z.string().nullable(), bindingId: id,
  status: z.enum(['eligible', 'manual', 'channel', 'noPermission']) }));
export const operationHeader = z.object({ 'idempotency-key': z.string().max(80) });

export const summaryResponse = z.object({ state: z.enum(states), version: reportedVersion.nullable(), lastSeen: timestamp.nullable(), previewUpdates: z.boolean() });
export const targetResponse = z.object({ id, version: updateVersion });
export const policyResponse = z.object({ update: targetResponse.nullable() });
export const heartbeatResponse = policyResponse.extend({
  revision, intervalSeconds: intervalSeconds.nullable(), acceptsResourceSnapshot: z.literal(true),
  acceptsInventoryProfile: z.literal(true),
  acceptsPreviewUpdates: z.literal(true).optional(),
  acceptsMonitoringSeconds: z.literal(true).optional(),
  monitoring: monitoringPolicy.optional(),
});
export const detailResponse = summaryResponse.extend({
  serverId: id, os: z.string().nullable(), arch: z.string().nullable(), build: z.string().nullable(),
  monitoringSupported: z.literal(true).optional(),
  inviteExpiresAt: timestamp.nullable(),
  inventoryProfileReportedAt: timestamp.nullable(),
  resourceSnapshot: resourceSnapshot.extend({ reportedAt: timestamp, stale: z.boolean() }).nullable(),
  config: z.object({ revision, intervalSeconds: intervalSeconds.nullable(), defaultIntervalSeconds: intervalSeconds.nullable(), appliedRevision: revision.nullable(), effectiveIntervalSeconds: intervalSeconds.nullable() }),
  manualUpdate: z.boolean(),
  update: targetResponse.extend({ waveId: id.nullable(), status: z.enum(['waiting', 'paused', 'unknown', ...deviceResults]), enabled: z.boolean(), updatedAt: timestamp, message: z.null() }).nullable(),
  capabilities: z.object({ bind: z.boolean(), configure: z.boolean(), update: z.boolean(), history: z.boolean() }),
});
export const historyResponse = z.object({
  id: z.string(), serverId: id, recordId: id.nullable(), waveId: id.nullable(),
  kind: z.enum(['binding', 'config', 'update']), action: z.enum(['invite', 'enroll', 'revoke', 'replaceInvite', 'configure', 'assign', 'pause', 'follow', ...deviceResults]),
  from: z.string().nullable(), to: z.string().nullable(), actorId: z.string(), at: timestamp,
  version: updateVersion.nullable(), revision: revision.nullable(), intervalSeconds: intervalSeconds.nullable(),
});
export const historyMeta = z.object({ page: z.number().int(), pageSize: z.number().int(), total: z.number().int() });

const stage = z.object({ name: z.string(), title: z.string(), final: z.boolean(), meta: z.record(z.string(), z.json()) });
const transition = z.object({
  name: z.string(), title: z.string(), from: z.array(z.string()), to: z.array(z.string()), effects: z.array(z.string()),
  accept: z.array(z.string()), manual: z.boolean(), meta: z.record(z.string(), z.json()),
});
export const definitionResponse = z.object({
  description: z.object({
    name: z.string(), key: z.string(), version: z.number().int(), definitionField: z.string().optional(), initial: z.string(),
    initialStates: z.array(z.string()), states: z.array(z.string()), stateInfo: z.array(stage), transitions: z.array(transition),
    continuations: z.array(z.object({ effect: z.string(), onSuccess: z.string().optional(), onFailure: z.string().optional() })),
    onEnter: z.record(z.string(), z.array(z.string())),
    triggers: z.array(z.object({ name: z.string(), transition: z.string(), when: z.array(z.string()) })),
  }),
  parameters: z.record(z.string(), z.json()), diagram: z.string(),
});
