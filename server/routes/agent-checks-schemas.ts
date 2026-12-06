import { isIP } from 'node:net';
import { z } from 'zod';
import { maxConfigRevision } from '../providers/host-agent-state.js';
import { inventoryIdPattern } from '../providers/inventory-validation.js';

const id = z.string().regex(inventoryIdPattern);
const uuid = z.uuidv4();
const revision = z.number().int().min(1).max(maxConfigRevision);
const statusCode = z.number().int().min(100).max(599);
const forbiddenSuffix = /^(?:alt|arpa|example|internal|invalid|lan|local|localdomain|localhost|onion|test)$/iu;
export const maxDeviceChecks = 20;
export const maxCheckAgents = 50;

// 使用独立的域名和端口字段；不接受 IP 字面量、搜索域、凭据、范围或通配符。
const host = z.string().max(253).refine((value) => {
  if (isIP(value) || !/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/iu.test(value)) return false;
  return !forbiddenSuffix.test(value.slice(value.lastIndexOf('.') + 1));
}, 'Use one public DNS hostname.').transform((value) => value.toLowerCase());
const port = z.number().int().min(1).max(65_535);
const path = z.string().max(240).refine((value) => /^\/[\x21-\x7e]*$/u.test(value) && !/[\\?#]/u.test(value) &&
  !/%(?![\da-f]{2})/iu.test(value), 'Use an absolute HTTP path without query, fragment or credentials.');
const processName = z.string().min(1).max(64).refine((value) => value.trim() === value && Buffer.byteLength(value) <= 64 &&
  value !== '.' && value !== '..' && !/[\\/:\p{Cc}*?]/u.test(value), 'Use one exact executable name without a path.');

export const checkTarget = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('http'), scheme: z.enum(['http', 'https']), host, port, path, statusMin: statusCode, statusMax: statusCode })
    .refine(({ statusMin, statusMax }) => statusMin <= statusMax, { path: ['statusMax'], error: 'The expected status range is reversed.' }),
  z.strictObject({ kind: z.literal('tcp'), host, port }),
  z.strictObject({ kind: z.literal('process'), name: processName }),
]);

const checkDefinition = z.strictObject({
  label: z.string().trim().min(1).max(100).refine((value) => !/\p{Cc}/u.test(value)),
  target: checkTarget,
  intervalSeconds: z.number().int().min(30).max(3600),
  timeoutSeconds: z.number().int().min(1).max(10),
  enabled: z.boolean(),
});
const serverIds = z.array(id).min(1).max(maxCheckAgents).refine((ids) => new Set(ids).size === ids.length);
export const checkCreate = checkDefinition.extend({ serverIds });
export const checkUpdate = z.union([checkCreate.extend({ expectedRevision: revision }), z.strictObject({ enabled: z.boolean(), expectedRevision: revision })]);
export const checkDelete = z.strictObject({ expectedRevision: z.coerce.number().pipe(revision) });
export const checkParams = z.object({ checkId: uuid });
export const checkAgentParams = checkParams.extend({ serverId: id });

const paging = { page: z.coerce.number().int().min(1).max(10_000).default(1), pageSize: z.coerce.number().int().min(1).max(50).default(20) };
export const checkPage = z.object(paging);
export const checkPageMeta = z.object({ page: z.number().int(), pageSize: z.number().int(), total: z.number().int() });
export const agentCheckAssignment = checkDefinition.pick({ target: true, intervalSeconds: true, timeoutSeconds: true }).extend({ id: uuid, revision });
const outcomes = z.enum(['reachable', 'unreachable', 'blocked', 'present', 'absent', 'incomplete']);
export const agentCheckResult = z.strictObject({
  assignmentId: uuid, revision, observationId: uuid, outcome: outcomes,
  durationMs: z.number().int().min(0).max(60_000), httpStatus: statusCode.optional(),
});

const health = z.enum(['up', 'down', 'unknown']);
const targetState = z.enum(['up', 'down', 'unknown', 'unreported', 'offline', 'paused']);
const aggregateState = z.enum(['up', 'down', 'partial', 'unknown', 'unreported', 'offline', 'paused']);
export const resultView = z.object({
  id: uuid, revision, receivedAt: z.iso.datetime(), status: health, outcome: outcomes,
  durationMs: z.number().int().nonnegative(), httpStatus: statusCode.nullable(),
});
export const checkAssignableServer = z.object({ id, name: z.string().nullable(), os: z.string().nullable() });
const checkRecipient = checkAssignableServer.extend({ status: targetState, latest: resultView.nullable() });
export const checkView = checkDefinition.extend({
  id: uuid, revision, status: aggregateState, recipients: z.array(checkRecipient), canManage: z.boolean(),
});
export const legacyCheck = z.object({ label: z.string(), target: checkTarget });

export type CheckTarget = z.infer<typeof checkTarget>;
export type CheckDefinition = z.infer<typeof checkDefinition>;
export type CheckCreate = z.infer<typeof checkCreate>;
export type CheckUpdate = z.infer<typeof checkUpdate>;
export type AgentCheckAssignment = z.infer<typeof agentCheckAssignment>;
export type AgentCheckResult = z.infer<typeof agentCheckResult>;
export type ResultView = z.infer<typeof resultView>;
export type CheckView = z.infer<typeof checkView>;
export type AssignableServer = z.infer<typeof checkAssignableServer>;
