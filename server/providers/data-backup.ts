import { ApiError } from '@nocobase/app-server/router';
import {
  isUniqueConstraintViolation,
  type DatabaseConnection,
} from '@nocobase/db';
import { basicDataMaxBytes } from '../../shared/data-backup.js';
import { type InventoryKind } from '../../shared/inventory.js';
import {
  basicDataHeader,
  basicDataTables,
  type BasicDataPackage,
} from './data-backup-schema.js';
import {
  policyError,
  readReminderPolicy,
  writeReminderPolicy,
} from './inventory-reminders-policy.js';
import { inventoryValues } from './inventory-validation.js';

// 按依赖顺序导入；同一顺序也用于导出和错误定位。
const tableOrder = [
  'providers',
  'servers',
  'domains',
  'deployments',
  'dockers',
  'domainServers',
  'dockerDeployments',
  'maintenance',
] as const satisfies readonly (keyof BasicDataPackage['tables'])[];

const foreignKeys = {
  servers: { providerId: 'providers' },
  domains: { registrarId: 'providers', dnsProviderId: 'providers' },
  deployments: { domainId: 'domains', serverId: 'servers' },
  dockers: { serverId: 'servers' },
  domainServers: { domainId: 'domains', serverId: 'servers' },
  dockerDeployments: { dockerId: 'dockers', deploymentId: 'deployments' },
  maintenance: { serverId: 'servers' },
} as const;

export function exportBasicData(
  connection: DatabaseConnection,
  exportedAt: string,
): Promise<string> {
  // 台账与提醒配置来自同一读事务。
  return connection.transaction(async (tx) => {
    const { settings, revision } = await readReminderPolicy(tx);
    const reminderPolicy =
      revision === null
        ? null
        : {
            enabled: settings.enabled,
            timezone: settings.timezone,
            rules: settings.rules,
          };
    const header = JSON.stringify({
      ...basicDataHeader,
      exportedAt,
      reminderPolicy,
    });
    const parts: string[] = [];
    let bytes = 0;
    function append(part: string) {
      bytes += Buffer.byteLength(part);
      if (bytes > basicDataMaxBytes) {
        throw new ApiError({
          status: 'INVALID_ARGUMENT',
          reason: 'DATA_BACKUP_LIMIT',
          domain: 't-one',
          message:
            'The basic-data package exceeds the download and upload limit.',
          httpStatus: 413,
        });
      }
      parts.push(part);
    }
    append(`{"data":${header.slice(0, -1)},"tables":{`);
    for (const [index, name] of tableOrder.entries()) {
      if (index) append(',');
      append(`"${name}":[`);
      const { collection, key, row } = basicDataTables[name];
      const fields = Object.keys(row.shape);
      const repo = tx.repository(collection);
      const pageSize = 100;
      for (let offset = 0; ; offset += pageSize) {
        const records = await repo.findMany({
          select: (select) => select.fields(...fields),
          sort: (sort) => key.map((field) => sort.field(field).asc()),
          limit: pageSize,
          offset,
        });
        for (const [position, record] of records.entries()) {
          append(`${offset || position ? ',' : ''}${JSON.stringify(record)}`);
        }
        if (records.length < pageSize) break;
      }
      append(']');
    }
    append('}}}');
    return parts.join('');
  });
}

function validateReferences(tables: BasicDataPackage['tables']) {
  // 数据包必须自包含，不能把源站记录悄悄绑定到目标站同 ID 的不同资源。
  const ids = {
    providers: new Set(tables.providers.map(({ id }) => id)),
    servers: new Set(tables.servers.map(({ id }) => id)),
    domains: new Set(tables.domains.map(({ id }) => id)),
    deployments: new Set(tables.deployments.map(({ id }) => id)),
    dockers: new Set(tables.dockers.map(({ id }) => id)),
  };
  for (const [name, links] of Object.entries(foreignKeys)) {
    const rows: readonly Record<string, unknown>[] =
      tables[name as keyof typeof foreignKeys];
    const references = Object.entries<keyof typeof ids>(links);
    for (const [index, row] of rows.entries()) {
      for (const [field, target] of references) {
        const value = row[field];
        if (
          value === null ||
          (typeof value === 'string' && ids[target].has(value))
        )
          continue;
        throw new ApiError({
          status: 'INVALID_ARGUMENT',
          reason: 'DATA_BACKUP_REFERENCE',
          domain: 't-one',
          message: 'A resource referenced by the package is missing.',
          fieldViolations: [
            {
              field: `tables.${name}.${index}.${field}`,
              description: 'The referenced record must be in this package.',
            },
          ],
        });
      }
    }
  }
}

function ledgerField(field: string) {
  switch (field) {
    case 'providerId':
      return 'provider';
    case 'registrarId':
      return 'registrar';
    case 'dnsProviderId':
      return 'dnsProvider';
    case 'domainId':
      return 'domain';
    case 'serverId':
      return 'server';
    default:
      return field;
  }
}

function ledgerRow(
  kind: InventoryKind,
  row: BasicDataPackage['tables'][InventoryKind][number],
) {
  const { id, updatedAt, ...fields } = row;
  const { createdAt, ...values } = { createdAt: null, ...fields };
  const input = Object.fromEntries(
    Object.entries(values).map(([field, value]) => [
      ledgerField(field),
      field === 'price' && typeof value === 'string' ? Number(value) : value,
    ]),
  );
  // 复用台账输入校验（含地址、LOGO、域名和 IP），但保留价格文本与空值。
  const normalized = inventoryValues(kind, input, Object.keys(input), true);
  return {
    id,
    createdAt,
    updatedAt,
    ...Object.fromEntries(
      Object.entries(values).map(([field, value]) => [
        field,
        value === null || field === 'price'
          ? value
          : normalized.get(ledgerField(field)),
      ]),
    ),
  };
}

const insertBatchSize = 20; // 低于 SQLite 批量 INSERT 的参数上限。

export async function importBasicData(
  tx: DatabaseConnection,
  snapshot: BasicDataPackage,
): Promise<{ count: number; reminderPolicyImported: boolean }> {
  const { tables } = snapshot;
  validateReferences(tables);
  if (
    snapshot.version !== 1 &&
    !snapshot.reminderPolicy &&
    (snapshot.tables.servers.some(({ remind }) => remind) ||
      snapshot.tables.domains.some(({ remind }) => remind)) &&
    (await readReminderPolicy(tx)).settings.enabled
  ) {
    throw policyError(
      'ABORTED',
      'DATA_BACKUP_REMINDERS_ACTIVE',
      'Disable sending in the target before importing resources with reminders enabled.',
    );
  }
  let count = 0;
  for (const name of tableOrder) {
    const rows = tables[name];
    const repo = tx.repository(basicDataTables[name].collection);
    try {
      for (let offset = 0; offset < rows.length; offset += insertBatchSize) {
        const batch = rows.slice(offset, offset + insertBatchSize);
        const [first, ...rest] =
          name === 'domainServers' ||
          name === 'dockerDeployments' ||
          name === 'maintenance'
            ? batch
            : (batch as BasicDataPackage['tables'][InventoryKind]).map((row) =>
                ledgerRow(name, row),
              );
        if (!first) break;
        await repo.createMany({ values: [first, ...rest] });
      }
    } catch (error) {
      if (!isUniqueConstraintViolation(error)) throw error;
      throw new ApiError({
        status: 'ALREADY_EXISTS',
        reason: 'DATA_BACKUP_CONFLICT',
        domain: 't-one',
        message: 'A record ID or business key conflicts with another record.',
        metadata: { table: name },
        cause: error,
      });
    }
    if (name !== 'domainServers' && name !== 'dockerDeployments')
      count += rows.length;
  }
  const policy = snapshot.version === 1 ? null : snapshot.reminderPolicy;
  if (policy) {
    // 只在尚未配置的目标写入；导入本身不触发外部投递。
    await writeReminderPolicy(tx, null, {
      ...policy,
      enabled: false,
      receivers: [],
    });
  }
  return { count, reminderPolicyImported: policy !== null };
}
