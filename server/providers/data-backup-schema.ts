import { z } from 'zod';
import { inventory } from '../../shared/inventory.js';
import { maintenanceResults } from '../../shared/server-maintenance.js';
import { reminderPolicyFields } from './inventory-reminders-policy.js';
import { inventoryIdPattern, validDate } from './inventory-validation.js';

const id = z.string().regex(inventoryIdPattern);
const stamp = z.iso.datetime();
const identity = { id, createdAt: stamp.nullable(), updatedAt: stamp };
const text = z.string().nullable();
const number = z.number().nullable();
const date = z
  .string()
  .refine(validDate, 'Expected a real date in YYYY-MM-DD format.');
const expiry = {
  expiresAt: date.nullable(),
  price: z
    .string()
    .regex(/^\d{1,13}(?:\.\d{1,2})?$/)
    .nullable(),
  enabled: z.boolean(),
  remind: z.boolean(),
  notes: text,
};

// 备份字段需明确列出，不能自动携带账号关联或内部字段。
export const basicDataTables = {
  providers: {
    collection: inventory.providers.collection,
    key: ['id'],
    row: z.strictObject({
      ...identity,
      name: z.string(),
      website: text,
      consoleUrl: text,
      logoUrl: text,
      enabled: z.boolean(),
      notes: text,
    }),
  },
  servers: {
    collection: inventory.servers.collection,
    key: ['id'],
    row: z.strictObject({
      ...identity,
      name: z.string(),
      providerId: id.nullable(),
      account: text,
      instanceId: text,
      region: text,
      publicIps: z.array(z.string()).nullable(),
      privateIps: z.array(z.string()).nullable(),
      cpu: z.int().nullable(),
      memory: number,
      disk: number,
      bandwidth: number,
      os: text,
      agentNotes: text.optional(),
      managementUrl: text,
      openedAt: date.nullable(),
      ...expiry,
    }),
  },
  domains: {
    collection: inventory.domains.collection,
    key: ['id'],
    row: z.strictObject({
      ...identity,
      domain: z.string(),
      registrarId: id.nullable(),
      dnsProviderId: id.nullable(),
      registeredAt: date.nullable(),
      owner: text,
      ...expiry,
    }),
  },
  deployments: {
    collection: inventory.deployments.collection,
    key: ['id'],
    row: z.strictObject({
      ...identity,
      subdomain: z.string(),
      domainId: id,
      serverId: id,
      description: text,
    }),
  },
  dockers: {
    collection: inventory.dockers.collection,
    key: ['id'],
    row: z.strictObject({
      ...identity,
      serverId: id,
      name: z.string(),
      image: z.string(),
      ports: text,
      compose: text,
      command: text,
      notes: text,
    }),
  },
  domainServers: {
    collection: 'infraDomainServers',
    key: ['domainId', 'serverId'],
    row: z.strictObject({ domainId: id, serverId: id }),
  },
  dockerDeployments: {
    collection: 'infraDockerDeployments',
    key: ['dockerId', 'deploymentId'],
    row: z.strictObject({ dockerId: id, deploymentId: id }),
  },
  maintenance: {
    collection: 'infraServerMaintenance',
    key: ['id'],
    row: z.strictObject({
      id,
      serverId: id,
      performedAt: date,
      summary: z.string().trim().min(1).max(1000),
      notes: z.string().trim().max(4000).nullable(),
      result: z.enum(maintenanceResults).nullable(),
      registrarName: z.string().max(255).nullable(),
      registeredAt: stamp.nullable(),
    }),
  },
} as const;

export const basicDataHeader = {
  // 文件协议标识独立于部署名，保证已导出的基础数据仍可迁入新实例。
  format: 'infra-book-basic-data',
  version: 3,
} as const;

const tables = {
  providers: z.array(basicDataTables.providers.row),
  servers: z.array(basicDataTables.servers.row),
  domains: z.array(basicDataTables.domains.row),
  deployments: z.array(basicDataTables.deployments.row),
  dockers: z.array(basicDataTables.dockers.row),
  domainServers: z.array(basicDataTables.domainServers.row),
  dockerDeployments: z.array(basicDataTables.dockerDeployments.row),
  maintenance: z.array(basicDataTables.maintenance.row),
};

export const basicDataExportPackage = z.strictObject({
  format: z.literal(basicDataHeader.format),
  version: z.literal(basicDataHeader.version),
  exportedAt: stamp,
  reminderPolicy: reminderPolicyFields.nullable(),
  tables: z.strictObject(tables),
});

// V1/V2 没有不可变的创建时间或维护登记元数据，不用更新时间猜测。
const legacyTables = {
  ...tables,
  providers: z.array(basicDataTables.providers.row.omit({ createdAt: true })),
  servers: z.array(basicDataTables.servers.row.omit({ createdAt: true })),
  domains: z.array(basicDataTables.domains.row.omit({ createdAt: true })),
  deployments: z.array(basicDataTables.deployments.row.omit({ createdAt: true })),
  dockers: z.array(basicDataTables.dockers.row.omit({ createdAt: true })),
  maintenance: z.array(basicDataTables.maintenance.row.omit({ result: true, registrarName: true, registeredAt: true })),
};

// V1 也没有提醒规则或每条记录的提醒开关。
export const basicDataPackage = z.discriminatedUnion('version', [
  basicDataExportPackage,
  basicDataExportPackage.extend({
    version: z.literal(2),
    tables: z.strictObject(legacyTables),
  }),
  basicDataExportPackage.omit({ reminderPolicy: true }).extend({
    version: z.literal(1),
    tables: z.strictObject({
      ...legacyTables,
      servers: z.array(legacyTables.servers.element.omit({ remind: true })),
      domains: z.array(legacyTables.domains.element.omit({ remind: true })),
    }),
  }),
]);

export type BasicDataPackage = z.infer<typeof basicDataPackage>;
