import { isIP } from 'node:net';
import type { DatabaseConnection } from '@nocobase/db';
import { z } from 'zod';
import { sumHostVolumes } from '../../shared/host-volume-capacity.js';
import { inventory } from '../../shared/inventory.js';
import type { MonitoringTelemetry } from '../routes/host-agent-monitoring-schemas.js';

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

const volumeSection = '\n\n';
const gb = (bytes: number) => Math.round(bytes / 10_000_000) / 100;

export async function syncAgentInventoryVolumes(tx: DatabaseConnection, serverId: string, volumes: MonitoringTelemetry['volumes'], at: number) {
  const totals = sumHostVolumes(volumes);
  if (!totals) return;
  const servers = tx.repository(inventory.servers.collection);
  const filter = { id: serverId, agentInventorySync: true };
  const previous = await servers.findOne({ filter, select: (select) => select.fields('disk', 'agentNotes') });
  if (!previous) return;
  const base = typeof previous.agentNotes === 'string' ? previous.agentNotes.split(volumeSection, 1)[0] : undefined;
  const rows = [...volumes].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const notes = (base ?? '') + volumeSection + rows.map(({ name, usedBytes, totalBytes }) => `${name}  ${gb(usedBytes)} / ${gb(totalBytes)} GB`).join('\n');
  const disk = gb(totals.totalBytes);
  if (previous.disk != null && Number(previous.disk) === disk) {
    if (previous.agentNotes !== notes) await servers.updateMany({ filter, values: { agentNotes: notes } });
  } else {
    await servers.updateMany({ filter, values: { disk, agentNotes: notes, updatedAt: new Date(at).toISOString() } });
  }
}

export async function applyAgentInventory(tx: DatabaseConnection, serverId: string, profile: InventoryProfile, at: string) {
  // 采集失败时保留旧值；成功得到空的 IP 清单则应清空同类旧值。
  const servers = tx.repository(inventory.servers.collection);
  const filter = { id: serverId, agentInventorySync: true };
  const values = {
    ...profile.addresses,
    cpu: profile.cpu,
    ...(profile.memoryBytes !== undefined && { memory: gb(profile.memoryBytes) }),
    os: profile.os,
    agentNotes: [`Architecture: ${profile.architecture}`, ...(profile.kernel ? [`Kernel: ${profile.kernel}`] : [])].join('\n'),
  };
  const previous = await servers.findOne({ filter, select: (select) => select.fields(...Object.keys(values)) });
  if (!previous) return;
  const notes = previous.agentNotes;
  const volumesAt = typeof notes === 'string' ? notes.indexOf(volumeSection) : -1;
  // 资料心跳和磁盘快照是两条上报路径，更新架构或内核时保留最后一次逐卷用量。
  if (volumesAt >= 0 && typeof notes === 'string') values.agentNotes += notes.slice(volumesAt);
  if (Object.entries(values).every(([key, value]) => Array.isArray(value)
    ? Array.isArray(previous[key]) && JSON.stringify(previous[key]) === JSON.stringify(value)
    : previous[key] === value)) return;
  // 与人工编辑共用台账行；停止授权后的心跳不能再改写资料。
  await servers.updateMany({ filter, values: { ...values, updatedAt: at } });
}
