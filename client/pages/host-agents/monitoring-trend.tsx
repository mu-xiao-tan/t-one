import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { lazy, Suspense, useId, useMemo, useState } from 'react';
import { Button } from '#components/ui/button';
import { dayMs, type MonitoringWindow } from '../../../shared/monitoring-window.js';
import { monitoringMetricKeys, monitoringMetrics, type MonitoringAggregate, type MonitoringBucket, type MonitoringMetric } from './monitoring-model.js';
import { AgentStamp } from './status.js';

const TrendPlot = lazy(() => import('./trend-plot.js').then(({ TrendPlot }) => ({ default: TrendPlot })));
const strokes = [
  { color: 'var(--chart-1)', dash: undefined },
  { color: 'var(--chart-2)', dash: '7 4' },
  { color: 'var(--chart-4)', dash: '2 4' },
] as const;

const coreMetrics = ['cpu', 'memory'] as const;

export function MonitoringTrend({ historical, windowStart, windowEnd, metric, windows = false, showSystemDisk = true, compact = false }: MonitoringWindow & {
  readonly historical: readonly MonitoringBucket[];
  readonly metric?: MonitoringMetric;
  readonly windows?: boolean;
  readonly showSystemDisk?: boolean;
  readonly compact?: boolean;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const keys = metric ? [metric] : showSystemDisk ? monitoringMetricKeys : coreMetrics;
  const points = useMemo(() => historical.map((bucket) => ({ ...bucket, metrics: monitoringMetricKeys.map((key) => bucket[key]) })), [historical]);
  return <TelemetryLineChart points={points} windowStart={windowStart} windowEnd={windowEnd} maximum={100}
    series={keys.map((key) => ({ index: monitoringMetricKeys.indexOf(key), label: t(windows && key === 'cpu' ? 'agentTelemetry.windowsCpu' : monitoringMetrics[key]) }))}
    label={t('hostAgents.monitoring.chartTitle')} empty={t('hostAgents.monitoring.historyEmpty')} format={(value) => percent.format(value / 100)} compact={compact} />;
}

type ChartPoint = { readonly at: number; readonly spanSeconds: number; readonly metrics: readonly (MonitoringAggregate | null)[] };

export function TelemetryLineChart({ points, windowStart: start, windowEnd, series: displayed, maximum, label, empty, format, hint, valueOnly, compact = false }: MonitoringWindow & {
  readonly points: readonly ChartPoint[];
  readonly series: readonly { readonly index: number; readonly label: string }[];
  readonly maximum: number;
  readonly label: string;
  readonly empty: string;
  readonly hint?: string;
  readonly valueOnly?: boolean;
  readonly compact?: boolean;
  readonly format: (value: number) => string;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const titleId = useId();
  const descriptionId = useId();
  const [selectedAt, setSelectedAt] = useState<number>();
  const { buckets, series } = useMemo(() => {
    const buckets = points.filter((bucket) => displayed.some(({ index }) => bucket.metrics[index] != null));
    const series = displayed.map(({ index, label }) => {
      const data: [number, number | null][] = [];
      let previousEnd: number | undefined;
      for (const bucket of buckets) {
        const metric = bucket.metrics[index];
        // 缺失区间必须断开，不能画成连续采样，也不能补零。
        if (previousEnd !== undefined && previousEnd < bucket.at) data.push([previousEnd, null]);
        data.push([bucket.at, metric?.avg ?? null]);
        previousEnd = bucket.at + bucket.spanSeconds * 1_000;
      }
      return { index, label, data, stroke: strokes[index % strokes.length] };
    });
    return { buckets, series };
  }, [points, displayed]);
  const selection = buckets.findIndex((bucket) => bucket.at === selectedAt);
  const index = selection === -1 ? buckets.length - 1 : selection;
  const bucket = buckets[index];
  if (!bucket) return <p className='text-sm text-muted-foreground'>{empty}</p>;
  const selectedTime = new Date(bucket.at).toISOString();
  const sampleDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const span = windowEnd - start;
  const axisDate = new Intl.DateTimeFormat(locale, span <= dayMs
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric' }
    : span >= 30 * dayMs ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });

  return (
    <figure className={compact ? 'min-w-0 space-y-2' : 'flex min-w-0 flex-col gap-3 rounded-md border p-3'}>
      <figcaption className='flex flex-col gap-1'>
        <span id={titleId} className='text-sm font-medium'>{label}</span>
        <span id={descriptionId} className='text-sm text-muted-foreground'>{hint ?? t(compact ? 'home.monitoring.chartHint' : 'hostAgents.monitoring.chartHint')}</span>
      </figcaption>
      <Suspense fallback={<div role='img' aria-labelledby={titleId} aria-describedby={descriptionId} className={compact ? 'h-36' : 'h-52'} />}>
        <TrendPlot start={start} end={windowEnd} maximum={maximum} series={series} at={compact ? undefined : bucket.at}
          compact={compact} format={format} date={axisDate} sampleDate={sampleDate} titleId={titleId} descriptionId={descriptionId} />
      </Suspense>
      {!compact && buckets.length > 1 ? (
        <input type='range' className='min-h-8 w-full accent-primary' min={0} max={buckets.length - 1} value={index}
          aria-label={t('hostAgents.monitoring.samplePosition')} aria-valuetext={sampleDate.format(bucket.at)}
          onChange={(event) => setSelectedAt(buckets[event.currentTarget.valueAsNumber]?.at)} />
      ) : null}
      {!compact && buckets.length > 1 ? <div className='flex flex-wrap items-center gap-2'>
        <Button type='button' variant='outline' disabled={index <= 0} onClick={() => setSelectedAt(buckets[index - 1]?.at)}>{t('hostAgents.monitoring.olderSample')}</Button>
        <Button type='button' variant='outline' disabled={index === buckets.length - 1} onClick={() => setSelectedAt(buckets[index + 1]?.at)}>{t('hostAgents.monitoring.newerSample')}</Button>
      </div> : null}
      <div aria-live={compact ? undefined : 'polite'} className='flex flex-col gap-2 text-sm'>
        <p className='font-medium'>{compact ? `${t('agentTelemetry.latestRetainedSample')}: ` : null}<AgentStamp value={selectedTime} /></p>
        <dl className='grid gap-2 md:grid-cols-3'>
          {series.map(({ index, label, stroke }) => {
            const metric = bucket.metrics[index];
            return (
              <div key={index} className='min-w-0'>
                <dt className='flex items-center gap-2'>
                  <svg aria-hidden='true' width='20' height='8' className='shrink-0'><line x1='1' x2='19' y1='4' y2='4' stroke={stroke.color} strokeDasharray={stroke.dash} strokeWidth={2} /></svg>
                  {label}
                </dt>
                <dd className='wrap-anywhere text-muted-foreground tabular-nums'>
                  {metric ? valueOnly || compact ? format(metric.avg) : t('hostAgents.monitoring.aggregate', {
                    avg: format(metric.avg),
                    min: format(metric.min),
                    max: format(metric.max),
                  }) : t('hostAgents.monitoring.unknown')}
                </dd>
              </div>
            );
          })}
        </dl>
      </div>
    </figure>
  );
}
