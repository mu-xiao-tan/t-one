import type { Translator } from '@nocobase/i18n';
import { z } from 'zod';
import { hostVolumeTotalKey, sumHostVolumes } from '../../../shared/host-volume-capacity.js';
import type { MonitoringDays, MonitoringTelemetry, TelemetryChoice } from './monitoring-model.js';

export type TelemetryCategory = 'volume' | 'network' | 'load' | 'disk' | 'process';
export type TelemetryKey = 'load' | 'processCount' | typeof hostVolumeTotalKey | `${Exclude<TelemetryCategory, 'load'>}:${string}`;
export type TelemetrySource = Readonly<{ key: TelemetryKey; name?: string }>;

type Reading = number | null;

export function isTelemetryKey(key: unknown): key is TelemetryKey {
  return typeof key === 'string' && (key === hostVolumeTotalKey || /^(?:load|processCount|(?:volume|network|disk|process):[0-9a-f]{16})$/u.test(key));
}

export const telemetryKeySchema = z.custom<TelemetryKey>(isTelemetryKey);

export function telemetryCategory(key: TelemetryKey): TelemetryCategory {
  if (key === 'load') return 'load';
  if (key.startsWith('volume:')) return 'volume';
  if (key.startsWith('network:')) return 'network';
  if (key.startsWith('disk:')) return 'disk';
  return 'process';
}

export function telemetrySourceLabel(t: Translator, { key, name }: TelemetrySource) {
  if (key === 'load') return t('agentTelemetry.load');
  if (key === 'processCount') return t('agentTelemetry.processCount');
  if (key === hostVolumeTotalKey) return t('agentTelemetry.volumeTotal');
  const category = telemetryCategory(key);
  return name ? t(`agentTelemetry.${category}`, { name }) : t(telemetryCategoryLabels[category]);
}

export const telemetryCategoryLabels = {
  volume: 'agentTelemetry.volumes', network: 'agentTelemetry.interfaces', load: 'agentTelemetry.load',
  disk: 'agentTelemetry.diskIo', process: 'agentTelemetry.processResources',
} as const;

export function monitoringRangeLabel(t: Translator, days: MonitoringDays) {
  return days === 1 ? t('agentTelemetry.last24Hours') : t('hostAgents.monitoring.days', { count: days });
}

export function telemetrySources(choices: readonly TelemetryChoice[], live?: MonitoringTelemetry, windows = false) {
  const sources = new Map<TelemetryKey, TelemetrySource>();
  for (const { key, name } of choices) {
    if (isTelemetryKey(key) && !(windows && key === 'load')) sources.set(key, { key, name });
  }
  if (live) {
    if (live.load && !windows) sources.set('load', { key: 'load' });
    if (sumHostVolumes(live.volumes)) sources.set(hostVolumeTotalKey, { key: hostVolumeTotalKey });
    for (const row of live.volumes) sources.set(`volume:${row.id}`, { key: `volume:${row.id}`, name: row.name });
    for (const row of live.interfaces) sources.set(`network:${row.id}`, { key: `network:${row.id}`, name: row.name });
    for (const row of live.diskIo) sources.set(`disk:${row.id}`, { key: `disk:${row.id}`, name: row.name });
  }
  return [...sources.values()].sort((left, right) =>
    Number(right.key === hostVolumeTotalKey || right.key === 'processCount') - Number(left.key === hostVolumeTotalKey || left.key === 'processCount'));
}

export function telemetryReadings(key: TelemetryKey, live?: MonitoringTelemetry): readonly Reading[] | undefined {
  if (!live) return;
  if (key === 'load') return live.load ? [live.load.one, live.load.five, live.load.fifteen] : undefined;
  const id = key.slice(key.indexOf(':') + 1);
  switch (telemetryCategory(key)) {
    case 'volume': {
      const volume = key === hostVolumeTotalKey ? sumHostVolumes(live.volumes) : live.volumes.find((row) => row.id === id);
      return volume && [volume.totalBytes > 0 ? 100 * volume.usedBytes / volume.totalBytes : null, volume.usedBytes, volume.totalBytes];
    }
    case 'network': {
      const row = live.interfaces.find((row) => row.id === id);
      return row && [row.rxBytesPerSecond, row.txBytesPerSecond, row.rxBytes, row.txBytes, row.rxLinkBitsPerSecond, row.txLinkBitsPerSecond];
    }
    case 'disk': {
      const row = live.diskIo.find((row) => row.id === id);
      return row && [row.readBytesPerSecond, row.writeBytesPerSecond];
    }
  }
}
