import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { hostVolumeTotalKey } from '../../../shared/host-volume-capacity.js';
import { ReadFeedback } from '../inventory/feedback.js';
import { useMonitoring, type MonitoringDays, type TelemetryChoice } from './monitoring-model.js';
import { TelemetryLineChart } from './monitoring-trend.js';
import { useTelemetryFormat } from './telemetry-format.js';

export function HostTelemetryTrends({ serverId, days, choices }: {
  readonly serverId: string;
  readonly days: MonitoringDays;
  readonly choices: readonly TelemetryChoice[];
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const selectId = useId();
  const [selected, setSelected] = useState<string>();
  const items = choices.map(({ key, name }) => ({ value: key, label: key === 'load' ? t('agentTelemetry.load')
    : key === hostVolumeTotalKey ? t('agentTelemetry.volumeTotal')
      : key.startsWith('volume:') ? t('agentTelemetry.volume', { name })
        : key.startsWith('network:') ? t('agentTelemetry.network', { name }) : t('agentTelemetry.disk', { name }) }));
  const choice = items.find(({ value }) => value === selected) ?? items[0];
  return (
    <section aria-labelledby={headingId} className='flex min-w-0 flex-col gap-2'>
      <h5 id={headingId} className='text-sm font-semibold'>{t('agentTelemetry.history')}</h5>
      {choice ? (
        <>
          <div className='flex flex-wrap items-center gap-2'>
            <FieldLabel htmlFor={selectId}>{t('agentTelemetry.choose')}</FieldLabel>
            <Select<string> items={items} value={choice.value} onValueChange={(value) => setSelected(value ?? undefined)}>
              <SelectTrigger id={selectId} aria-label={t('agentTelemetry.choose')} className='max-w-full'><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>{items.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
          </div>
          <SelectedTelemetryTrend key={`${serverId}:${days}:${choice.value}`} serverId={serverId} days={days} selection={choice.value} label={choice.label} />
        </>
      ) : <p className='text-sm text-muted-foreground'>{t('agentTelemetry.emptyHistory')}</p>}
    </section>
  );
}

function SelectedTelemetryTrend({ serverId, days, selection, label }: {
  readonly serverId: string;
  readonly days: MonitoringDays;
  readonly selection: string;
  readonly label: string;
}) {
  const { t } = useTranslation();
  const format = useTelemetryFormat();
  const read = useMonitoring(serverId, days, selection);
  if (read.error || !read.data) return <ReadFeedback identity={read.path} error={read.error} retry={read.reload} />;
  const points = read.data.telemetryHistory?.points ?? [];
  const empty = t('agentTelemetry.noSeries');
  const hint = t('agentTelemetry.chartHint');
  const { windowEnd } = read.data;
  const graph = (chartLabel: string, entries: readonly [index: number, label: string][], kind: 'percent' | 'bytes' | 'number' | 'rate' | 'link') => {
    let maximum = kind === 'percent' ? 100 : 0;
    if (kind !== 'percent') {
      for (const point of points) {
        for (const [index] of entries) maximum = Math.max(maximum, point.metrics[index]?.max ?? 0);
      }
    }
    return <TelemetryLineChart points={points} days={days} windowEnd={windowEnd} maximum={maximum || 1} label={chartLabel} empty={empty} hint={hint}
      series={entries.map(([index, label]) => ({ index, label }))} format={format[kind]} />;
  };
  if (selection === 'load') return graph(label, [[0, t('agentTelemetry.load1')], [1, t('agentTelemetry.load5')], [2, t('agentTelemetry.load15')]], 'number');
  if (selection.startsWith('volume:')) return (
    <div className='grid min-w-0 gap-2 lg:grid-cols-2'>
      {graph(t('agentTelemetry.usedPercent'), [[0, t('agentTelemetry.usedPercent')]], 'percent')}
      {graph(label, [[1, t('agentTelemetry.used')], [2, t('agentTelemetry.total')]], 'bytes')}
    </div>
  );
  if (selection.startsWith('network:')) return (
    <div className='grid min-w-0 gap-2 lg:grid-cols-2'>
      {graph(label, [[0, t('agentTelemetry.rxRate')], [1, t('agentTelemetry.txRate')]], 'rate')}
      {graph(t('agentTelemetry.interfaceCounters'), [[2, t('agentTelemetry.rxBytes')], [3, t('agentTelemetry.txBytes')]], 'bytes')}
      {graph(t('agentTelemetry.linkSpeeds'), [[4, t('agentTelemetry.rxLink')], [5, t('agentTelemetry.txLink')]], 'link')}
    </div>
  );
  return graph(label, [[0, t('agentTelemetry.read')], [1, t('agentTelemetry.write')]], 'rate');
}
