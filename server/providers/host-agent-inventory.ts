import { isIP } from 'node:net';
import type { DatabaseConnection } from '@nocobase/db';
import { z } from 'zod';
import { inventory } from '../../shared/inventory.js';

export const agentInventoryFields = ['publicIps', 'privateIps', 'cpu', 'memory', 'disk', 'os'] as const;
const plainText = (max: number) => z.string().min(1).max(max).regex(/^[^\p{Cc}\p{Cf}]+$/u);
const address = z.string().max(45).refine((value) => !value.includes('%') && isIP(value) !== 0)
  .transform((value) => isIP(value) === 6 ? new URL(`http://[${value}]/`).hostname.slice(1, -1) : value);
const addressList = z.array(address).max(100).transform((value) => [...new Set(value)].sort());
const capacity = z.number().positive().max(Number.MAX_SAFE_INTEGER);

export const inventoryProfile = z.strictObject({
  addresses: z.strictObject({ publicIps: addressList, privateIps: addressList }).refine(({ publicIps, privateIps }) => {
    const publicSet = new Set(publicIps);
    return privateIps.every((ip) => !publicSet.has(ip));
  }).optional(),
  cpu: z.number().int().positive().max(2_147_483_647),
  memoryBytes: capacity.optional(),
  systemDiskBytes: capacity.optional(),
  os: plainText(255),
  architecture: z.literal('amd64'),
  kernel: plainText(255).optional(),
});
export type InventoryProfile = z.output<typeof inventoryProfile>;

export async function applyAgentInventory(tx: DatabaseConnection, serverId: string, profile: InventoryProfile, at: string) {
  // 采集失败时保留旧值；成功得到空的 IP 清单则应清空同类旧值。
  const gb = (bytes: number) => Math.round(bytes / 10_000_000) / 100;
  const values = {
    ...profile.addresses,
    cpu: profile.cpu,
    ...(profile.memoryBytes !== undefined && { memory: gb(profile.memoryBytes) }),
    ...(profile.systemDiskBytes !== undefined && { disk: gb(profile.systemDiskBytes) }),
    os: profile.os,
    agentNotes: [`Architecture: ${profile.architecture}`, ...(profile.kernel ? [`Kernel: ${profile.kernel}`] : [])].join('\n'),
  };
  const servers = tx.repository(inventory.servers.collection);
  const filter = { id: serverId, agentInventorySync: true };
  const previous = await servers.findOne({ filter, select: (select) => select.fields(...Object.keys(values)) });
  if (!previous || Object.entries(values).every(([key, value]) => Array.isArray(value)
    ? Array.isArray(previous[key]) && JSON.stringify(previous[key]) === JSON.stringify(value)
    : previous[key] === value)) return;
  // 与人工编辑共用台账行；停止授权后的心跳不能再改写资料。
  await servers.updateMany({ filter, values: { ...values, updatedAt: at } });
}
