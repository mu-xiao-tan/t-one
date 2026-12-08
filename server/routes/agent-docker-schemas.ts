import { z } from 'zod';
import { serverParams } from './host-agent-schemas.js';

export const digest = z.string().regex(/^sha256:[a-f0-9]{64}$/);
const hexId = z.string().regex(/^[a-f0-9]{64}$/);
const localName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/);
const imageReference = z.string().min(1).regex(/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/);
const maxDockerTargets = 16;
export const availability = z.enum(['available', 'disabled', 'unsupported', 'unavailable']);
export const eligibility = z.enum(['eligible', 'unmanaged', 'notRunning', 'noHealthcheck', 'unhealthy', 'unsupportedService', 'digestUnavailable', 'upToDate']);
const candidate = z.strictObject({ containerId: hexId, sourceId: digest, digest });
export const dockerTargetParams = serverParams.extend({ target: hexId });
export const dockerContainer = z.strictObject({
  target: hexId, containerId: hexId, name: localName, project: localName.nullable(), service: localName.nullable(),
  status: z.enum(['created', 'running', 'paused', 'restarting', 'removing', 'exited', 'dead', 'unknown']),
  health: z.enum(['none', 'starting', 'healthy', 'unhealthy', 'unknown']),
  image: imageReference.max(255),
  candidateImage: imageReference.max(327).optional(),
  sourceId: digest, installedDigest: digest.nullable(), remoteDigest: digest.nullable(), eligibility,
  imageCheck: z.strictObject({
    status: z.enum(['pending', 'current', 'different', 'failed', 'uncomparable', 'untracked']),
    checkedAt: z.iso.datetime().optional(),
  }).optional(),
});
export const dockerSnapshot = z.strictObject({
  availability, containers: z.array(dockerContainer).max(maxDockerTargets), truncated: z.boolean(),
}).superRefine((value, ctx) => {
  if (value.availability !== 'available' && (value.containers.length || value.truncated)) {
    ctx.addIssue({ code: 'custom', message: 'Only available snapshots contain inventory.' });
  }
  if (new Set(value.containers.map((row) => row.target)).size !== value.containers.length) {
    ctx.addIssue({ code: 'custom', message: 'Docker targets must be unique.' });
  }
  if (value.containers.some((row) => row.eligibility === 'eligible' && (!row.remoteDigest || row.status !== 'running' || row.health !== 'healthy' || !row.project || !row.service))) {
    ctx.addIssue({ code: 'custom', message: 'An eligible update requires a healthy Compose service and a verified candidate digest.' });
  }
});
const minute = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const dockerWindow = z.strictObject({ start: minute, end: minute, timeZone: z.string().regex(/^[A-Za-z][A-Za-z0-9_+/-]{0,79}$/) });
export const policyInput = z.strictObject({ window: dockerWindow.nullable() });
export const confirmInput = candidate;
export const confirmUpdatesInput = z.strictObject({
  targets: z.array(candidate.extend({ target: hexId })).min(1).max(maxDockerTargets)
    .refine((targets) => new Set(targets.map(({ target }) => target)).size === targets.length, 'Docker targets must be unique.'),
});
export const confirmUpdatesResponse = z.object({ ids: z.array(z.uuid()).min(1).max(maxDockerTargets) });
export const dockerSyncInput = z.strictObject({ snapshot: dockerSnapshot.optional() });
export const dockerClaim = candidate.extend({ id: z.uuid(), target: hexId, deadline: z.iso.datetime() });
export const dockerSyncResponse = z.object({ job: dockerClaim.nullable(), candidateImage: z.literal(true).optional(), imageCheck: z.literal(true).optional() });
export const dockerJobStatus = z.enum(['waiting', 'updating', 'succeeded', 'rolledBack', 'failed', 'expired']);
export const dockerJobReason = z.enum(['preconditionChanged', 'pullFailed', 'recreateFailed', 'healthFailed', 'rollbackFailed', 'expired']);
export const dockerResultInput = z.discriminatedUnion('status', [
  z.strictObject({ id: z.uuid(), status: z.literal('succeeded'), reason: z.null() }),
  z.strictObject({ id: z.uuid(), status: z.literal('rolledBack'), reason: z.literal('healthFailed') }),
  z.strictObject({ id: z.uuid(), status: z.literal('expired'), reason: z.literal('expired') }),
  z.strictObject({ id: z.uuid(), status: z.literal('failed'), reason: z.enum(['preconditionChanged', 'pullFailed', 'recreateFailed', 'rollbackFailed']) }),
]);
export const dockerJob = dockerClaim.extend({
  serverId: z.string(), name: localName, mode: z.enum(['manual', 'auto']),
  status: dockerJobStatus, reason: dockerJobReason.nullable(), requestedAt: z.iso.datetime(), statusChangedAt: z.iso.datetime(),
  unconfirmed: z.boolean(),
});
const historyEntry = z.object({ transition: z.string(), from: dockerJobStatus.nullable(), to: dockerJobStatus, actorId: z.string(), at: z.iso.datetime() });
export const dockerJobDetail = dockerJob.extend({ history: z.array(historyEntry) });
export const dockerView = z.object({
  availability: availability.or(z.literal('notReported')), observedAt: z.iso.datetime().nullable(), truncated: z.boolean(), stale: z.boolean(),
  containers: z.array(dockerContainer.extend({ window: dockerWindow.nullable() })), canUpdate: z.boolean(),
  historicalProjects: z.array(z.string()).max(128).optional(),
});
export type DockerContainer = z.infer<typeof dockerContainer>;
export type DockerSnapshot = z.infer<typeof dockerSnapshot>;
export type DockerWindow = z.infer<typeof dockerWindow>;
export type DockerResult = z.infer<typeof dockerResultInput>;
export type DockerConfirm = z.infer<typeof confirmInput>;
export type DockerConfirmUpdates = z.infer<typeof confirmUpdatesInput>;
export type DockerConfirmUpdatesResponse = z.infer<typeof confirmUpdatesResponse>;
export type DockerJobStatus = z.infer<typeof dockerJobStatus>;
export type DockerJobView = z.infer<typeof dockerJob>;
export type DockerExecutionView = z.infer<typeof dockerJobDetail>;
export type DockerInventoryView = z.infer<typeof dockerView>;
