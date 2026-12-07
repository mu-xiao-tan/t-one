import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { RefreshIndicator } from '#components/loading';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { ReadFeedback } from '../inventory/feedback.js';
import type { MonitoringRange, MonitoringWindow } from '../../../shared/monitoring-window.js';
import { useMonitoring, type MonitoringTelemetry, type TelemetryPoint } from './monitoring-model.js';
import { TelemetryLineChart } from './monitoring-trend.js';
import { AgentStamp } from './status.js';
import { useTelemetryFormat } from './telemetry-format.js';
import { telemetryCategory, telemetryCategoryLabels, telemetryReadings, telemetrySourceLabel, type TelemetryCategory, type TelemetryKey, type TelemetrySource } from './telemetry-sources.js';

const sourceLabels = {
  volume: 'agentTelemetry.volumeSource', network: 'agentTelemetry.networkSource', load: 'agentTelemetry.load',
  disk: 'agentTelemetry.diskSource', process: 'agentTelemetry.processSource',
} as const;

export function TelemetryTrendGroup({ serverId, range, category, sources, latest, windows }: {
  readonly serverId: string;
  readonly range: MonitoringRange;
  readonly category: TelemetryCategory;
  readonly sources: readonly TelemetrySource[];
  readonly latest?: MonitoringTelemetry;
  readonly windows: boolean;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const selectId = useId();
  const [selected, setSelected] = useState<TelemetryKey>();
  const source = sources.find(({ key }) => key === selected) ?? sources[0];
  const items = sources.map((item) => ({ value: item.key, label: telemetrySourceLabel(t, item) }));
  if (!source && (category === 'disk' || category === 'process')) return null;
  return (
    <section aria-labelledby={headingId} className='flex min-w-0 flex-col gap-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h5 id={headingId} className='text-sm font-semibold'>{t(telemetryCategoryLabels[category])}</h5>
        {source && (category === 'volume' || sources.length > 1) ? (
          <div className='flex min-w-0 flex-wrap items-center gap-2'>
            <FieldLabel htmlFor={selectId}>{t(sourceLabels[category])}</FieldLabel>
            <Select<TelemetryKey> items={items} value={source.key} onValueChange={(value) => setSelected(value ?? undefined)}>
              <SelectTrigger id={selectId} className='min-w-0 max-w-full'><SelectValue /></SelectTrigger>
              <SelectContent>{items.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
            </Select>
          </div>
        ) : null}
      </div>
      {source ? <SelectedTrend key={source.key} serverId={serverId} range={range} source={source} latest={latest} />
        : <p className='text-sm text-muted-foreground'>{t(category === 'load' && windows ? 'agentTelemetry.windowsLoad' : 'agentTelemetry.unavailableCategory')}</p>}
    </section>
  );
}

function SelectedTrend({ serverId, range, source, latest }: {
  readonly serverId: string;
  readonly range: MonitoringRange;
  readonly source: TelemetrySource;
  readonly latest?: MonitoringTelemetry;
}) {
  const { t } = useTranslation();
  const read = useMonitoring(serverId, range, source.key);
  const values = telemetryReadings(source.key, latest);
  const points = read.data?.telemetryHistory?.points;
  return <>
    {values ? <CurrentTelemetry source={source} values={values} /> : null}
    {read.error || !read.data ? <ReadFeedback identity={read.path} error={read.error} retry={read.reload} /> : (
      <div className='relative min-w-0'>
        <RefreshIndicator pending={read.loading} identity={read.path} />
        <TelemetryTrend key={read.path} source={source} windowStart={read.data.windowStart} windowEnd={read.data.windowEnd} points={points} />
      </div>
    )}
    {values === undefined && !read.error && read.data && telemetryCategory(source.key) !== 'process'
      ? <p className='text-sm text-muted-foreground'>{t('agentTelemetry.noCurrentReading')}</p> : null}
  </>;
}

type ReadingFormat = 'percent' | 'bytes' | 'number' | 'rate' | 'link';
type ReadingSeries = readonly [index: number, label: string];

function telemetryGraphs(key: TelemetryKey) {
  if (key === 'processCount') return [['', [[0, 'agentTelemetry.processCount']], 'number']] as const;
  switch (telemetryCategory(key)) {
    case 'load': return [['', [[0, 'agentTelemetry.load1'], [1, 'agentTelemetry.load5'], [2, 'agentTelemetry.load15']], 'number']] as const;
    case 'volume': return [
      ['agentTelemetry.usedPercent', [[0, 'agentTelemetry.usedPercent']], 'percent'],
      ['', [[1, 'agentTelemetry.used'], [2, 'agentTelemetry.total']], 'bytes'],
    ] as const;
    case 'network': return [
      ['', [[0, 'agentTelemetry.rxRate'], [1, 'agentTelemetry.txRate']], 'rate'],
      ['agentTelemetry.interfaceCounters', [[2, 'agentTelemetry.rxBytes'], [3, 'agentTelemetry.txBytes']], 'bytes'],
      ['agentTelemetry.linkSpeeds', [[4, 'agentTelemetry.rxLink'], [5, 'agentTelemetry.txLink']], 'link'],
    ] as const;
    case 'disk': return [['', [[0, 'agentTelemetry.read'], [1, 'agentTelemetry.write']], 'rate']] as const;
    case 'process': return [
      ['agentTelemetry.processCpu', [[0, 'agentTelemetry.processCpu']], 'percent'],
      ['agentTelemetry.processMemory', [[1, 'agentTelemetry.processMemory']], 'bytes'],
    ] as const;
  }
}

function CurrentTelemetry({ source, values }: { readonly source: TelemetrySource; readonly values: readonly (number | null)[] }) {
  const { t } = useTranslation();
  const format = useTelemetryFormat();
  return <dl aria-label={t('agentTelemetry.currentValues')} className='flex min-w-0 flex-wrap gap-x-5 gap-y-2 rounded-md border p-3 text-sm'>
    {telemetryGraphs(source.key).flatMap(([, entries, kind]) => entries.map(([index, key]) => (
      <div key={index}>
        <dt className='text-muted-foreground'>{t(key)}</dt>
        <dd className='font-medium tabular-nums'>{format[kind](values[index])}</dd>
      </div>
    )))}
  </dl>;
}

export function TelemetryTrend({ source, points = [], windowStart, windowEnd }: MonitoringWindow & {
  readonly source: TelemetrySource;
  readonly points?: readonly TelemetryPoint[];
}) {
  const { t } = useTranslation();
  const format = useTelemetryFormat();
  const name = telemetrySourceLabel(t, source);
  const latest = points.at(-1);
  const category = telemetryCategory(source.key);
  if (!latest) return <p className='text-sm text-muted-foreground'>{t('agentTelemetry.noSeries')}</p>;
  const groups = telemetryGraphs(source.key).flatMap(([label, entries, kind]) => {
    const maximum = graphMaximum(points, entries, kind);
    return maximum === undefined ? [] : [{ label, entries, kind, maximum }];
  });
  if (!groups.length) return <p className='text-sm text-muted-foreground'>{t('agentTelemetry.noSeries')}</p>;
  return <div className='min-w-0 space-y-2'>
    {category === 'process' ? (
      <p className='text-sm text-muted-foreground'>{t('agentTelemetry.latestRetainedSample')}: <AgentStamp value={new Date(latest.at).toISOString()} /></p>
    ) : null}
    <div className='grid min-w-0 gap-2'>
      {groups.map(({ label, entries, kind, maximum }) => (
        <TelemetryLineChart key={label || source.key} points={points} windowStart={windowStart} windowEnd={windowEnd}
          maximum={maximum} label={label ? t(label) : name} empty={t('agentTelemetry.noSeries')} hint={t('agentTelemetry.chartHint')}
          series={entries.map(([index, key]) => ({ index, label: t(key) }))} format={format[kind]} />
      ))}
    </div>
  </div>;
}

function graphMaximum(points: readonly TelemetryPoint[], entries: readonly ReadingSeries[], kind: ReadingFormat) {
  let maximum: number | undefined;
  for (const point of points) {
    for (const [index] of entries) {
      const value = point.metrics[index]?.max;
      if (value !== undefined) maximum = Math.max(maximum ?? 0, value);
    }
  }
  return maximum === undefined ? undefined : Math.max(maximum, kind === 'percent' ? 100 : 1);
}
