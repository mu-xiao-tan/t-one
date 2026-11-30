import { randomUUID } from 'node:crypto';
import {
  isUniqueConstraintViolation,
  RepositoryError,
  type DatabaseConnection,
  type FilterBuilder,
  type RepositoryPolicy,
  type ScopedRepository,
  type SelectBuilder,
} from '@nocobase/db';
import {
  serviceProviderCollection,
  serviceProviderFields,
  serviceProviderUpdateFields,
} from './service-provider-permissions.js';

export interface ServiceProviderInput {
  name: string;
  website: string | null;
  notes: string | null;
}

export interface ServiceProviderRecord extends ServiceProviderInput {
  id: string;
  updatedAt: string;
}

export class ServiceProviderNameTaken extends Error {}

type ProviderStore = ScopedRepository<Partial<ServiceProviderRecord>>;

export function serviceProviderStore(
  connection: DatabaseConnection,
  policy: RepositoryPolicy,
): ProviderStore {
  return connection
    .repository<ServiceProviderRecord>(serviceProviderCollection)
    .withPolicy(policy);
}

const selectProvider = (
  select: SelectBuilder<Partial<ServiceProviderRecord>>,
) => select.fields(...serviceProviderFields);

export async function listServiceProviders(
  providers: ProviderStore,
  { q, page, pageSize }: { q: string; page: number; pageSize: number },
) {
  const search = (f: FilterBuilder<Partial<ServiceProviderRecord>>) =>
    f.or([
      f.string('name').includes(q, { mode: 'insensitive' }),
      f.string('website').includes(q, { mode: 'insensitive' }),
    ]);
  const where = q ? { filter: search } : {};
  const [rows, total] = await Promise.all([
    providers.findMany({
      ...where,
      select: selectProvider,
      sort: (sort) => [sort.field('name').asc(), sort.field('id').asc()],
      limit: pageSize,
      offset: (page - 1) * pageSize,
    }),
    providers.count(where),
  ]);
  return { data: rows.map(providerRecord), meta: { page, pageSize, total } };
}

export async function findServiceProvider(
  providers: ProviderStore,
  id: string,
) {
  const row = await providers.findOne({
    filter: { id },
    select: selectProvider,
  });
  return row && providerRecord(row);
}

export async function saveServiceProvider(
  providers: ProviderStore,
  input: ServiceProviderInput,
  id?: string,
): Promise<ServiceProviderRecord | undefined> {
  const read = providers.explainPolicy().read;
  if (!read) return undefined;
  // 更新同时受读取与编辑范围约束，不能先命中不可见记录再检查权限。
  const readScope = read === true ? true : read.scope;
  const values = { ...input, updatedAt: new Date().toISOString() };
  const targetId = id ?? randomUUID();
  const writable =
    id !== undefined && readScope !== true
      ? providers.narrow({
          update: { scope: readScope, fields: serviceProviderUpdateFields },
        })
      : providers;
  let row: Partial<ServiceProviderRecord>;
  try {
    const result =
      id === undefined
        ? await writable.createOne({
            values: { ...values, id: targetId },
            select: selectProvider,
          })
        : await writable.updateOne({
            filter: { id: targetId },
            values,
            select: selectProvider,
          });
    row = result.record;
  } catch (error) {
    if (error instanceof RepositoryError && error.code === 'RECORD_NOT_FOUND') {
      return undefined;
    }
    // 此处只处理台账写入，不把回执的唯一约束错误误报为名称重复。
    if (isUniqueConstraintViolation(error)) {
      throw new ServiceProviderNameTaken(undefined, { cause: error });
    }
    throw error;
  }
  // 写入结果不自动服从读取范围。检查记录写入后仍然可见，否则调用者回滚。
  if (
    readScope !== true &&
    !(await providers.exists({ filter: { id: targetId } }))
  ) {
    return undefined;
  }
  return providerRecord(row);
}

function providerRecord(
  row: Partial<ServiceProviderRecord>,
): ServiceProviderRecord {
  const { id, name, website, notes, updatedAt } = row;
  if (
    id === undefined ||
    name === undefined ||
    website === undefined ||
    notes === undefined ||
    updatedAt === undefined
  ) {
    throw new Error('Service provider projection is incomplete.');
  }
  return { id, name, website, notes, updatedAt };
}
