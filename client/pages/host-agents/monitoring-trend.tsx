import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, useMemo, useState } from 'react';
import { Button } from '#components/ui/button';
import { dayMs, type MonitoringWindow } from '../../../shared/monitoring-window.js';
import { monitoringMetricKeys, monitoringMetrics, type MonitoringAggregate, type MonitoringBucket, type MonitoringMetric } from './monitoring-model.js';
import { AgentStamp } from './status.js';

const strokes = [
  { color: 'var(--chart-1)', dash: undefined },
  { color: 'var(--chart-2)', dash: '7 4' },
  { color: 'var(--chart-4)', dash: '2 4' },
] as const;

const plot = { width: 800, height: 120, pad: 4 };
const coreMetrics = ['cpu', 'memory'] as const;

export function MonitoringTrend({ historical, windowStart, windowEnd, metric, windows = false, showSystemDisk = true }: MonitoringWindow & {
  readonly historical: readonly MonitoringBucket[];
  readonly metric?: MonitoringMetric;
  readonly windows?: boolean;
  readonly showSystemDisk?: boolean;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const keys = metric ? [metric] : showSystemDisk ? monitoringMetricKeys : coreMetrics;
  const points = useMemo(() => historical.map((bucket) => ({ ...bucket, metrics: monitoringMetricKeys.map((key) => bucket[key]) })), [historical]);
  return <TelemetryLineChart points={points} windowStart={windowStart} windowEnd={windowEnd} maximum={100}
    series={keys.map((key) => ({ index: monitoringMetricKeys.indexOf(key), label: t(windows && key === 'cpu' ? 'agentTelemetry.windowsCpu' : monitoringMetrics[key]) }))}
    label={t('hostAgents.monitoring.chartTitle')} empty={t('hostAgents.monitoring.historyEmpty')} format={(value) => percent.format(value / 100)} />;
}

type ChartPoint = { readonly at: number; readonly spanSeconds: number; readonly metrics: readonly (MonitoringAggregate | null)[] };

export function TelemetryLineChart({ points, windowStart: start, windowEnd, series: displayed, maximum, label, empty, format, hint, valueOnly }: MonitoringWindow & {
  readonly points: readonly ChartPoint[];
  readonly series: readonly { readonly index: number; readonly label: string }[];
  readonly maximum: number;
  readonly label: string;
  readonly empty: string;
  readonly hint?: string;
  readonly valueOnly?: boolean;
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
      let path = '';
      let previousEnd: number | undefined;
      for (const bucket of buckets) {
        const metric = bucket.metrics[index];
        if (!metric) {
          previousEnd = undefined;
          continue;
        }
        const point = `${timeX(bucket.at, start, windowEnd).toFixed(2)} ${axisY(metric.avg, maximum).toFixed(2)}`;
        // A zero-length segment with a round cap makes single samples visible without bridging gaps.
        path += previousEnd === bucket.at ? `L${point}` : `M${point}h0`;
        previousEnd = bucket.at + bucket.spanSeconds * 1_000;
      }
      return { index, label, path, stroke: strokes[index % strokes.length] };
    });
    return { buckets, series };
  }, [points, displayed, maximum, start, windowEnd]);
  const selection = buckets.findIndex((bucket) => bucket.at === selectedAt);
  const index = selection === -1 ? buckets.length - 1 : selection;
  const bucket = buckets[index];
  if (!bucket) return <p className='text-sm text-muted-foreground'>{empty}</p>;
  const selectedX = timeX(bucket.at, start, windowEnd);
  const selectedTime = new Date(bucket.at).toISOString();
  const sampleDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const span = windowEnd - start;
  const axisDate = new Intl.DateTimeFormat(locale, span <= dayMs
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric' }
    : span >= 30 * dayMs ? { month: 'short', day: 'numeric', year: 'numeric' } : { month: 'short', day: 'numeric' });

  return (
    <figure className='flex min-w-0 flex-col gap-3 rounded-md border p-3'>
      <figcaption className='flex flex-col gap-1'>
        <span id={titleId} className='text-sm font-medium'>{label}</span>
        <span id={descriptionId} className='text-sm text-muted-foreground'>{hint ?? t('hostAgents.monitoring.chartHint')}</span>
      </figcaption>
      <div className='grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1'>
        <div aria-hidden='true' className='flex flex-col justify-between text-right text-sm tabular-nums text-muted-foreground'>
          {[maximum, maximum / 2, 0].map((value) => <span key={value}>{format(value)}</span>)}
        </div>
        <svg role='img' aria-labelledby={titleId} aria-describedby={descriptionId} viewBox={`0 0 ${plot.width} ${plot.height}`} preserveAspectRatio='none' className='block h-32 w-full'>
          {[0, maximum / 2, maximum].map((value) => (
            <line key={value} x1={0} x2={plot.width} y1={axisY(value, maximum)} y2={axisY(value, maximum)} className='stroke-border' vectorEffect='non-scaling-stroke' />
          ))}
          <line x1={selectedX} x2={selectedX} y1={0} y2={plot.height} className='stroke-muted-foreground/60' vectorEffect='non-scaling-stroke' />
          {series.map(({ index, path, stroke }) => (
            <path key={index} d={path} fill='none' stroke={stroke.color} strokeDasharray={stroke.dash} strokeWidth={2} strokeLinecap='round' vectorEffect='non-scaling-stroke' />
          ))}
        </svg>
        <div className='col-start-2 flex flex-wrap justify-between gap-x-4 text-sm text-muted-foreground'>
          <time dateTime={new Date(start).toISOString()}>{axisDate.format(start)}</time>
          <time dateTime={new Date(windowEnd).toISOString()}>{axisDate.format(windowEnd)}</time>
        </div>
      </div>
      {buckets.length > 1 ? (
        <input type='range' className='min-h-8 w-full accent-primary' min={0} max={buckets.length - 1} value={index}
          aria-label={t('hostAgents.monitoring.samplePosition')} aria-valuetext={sampleDate.format(bucket.at)}
          onChange={(event) => setSelectedAt(buckets[event.currentTarget.valueAsNumber]?.at)} />
      ) : null}
      <div className='flex flex-wrap items-center gap-2'>
        <Button type='button' variant='outline' disabled={index <= 0} onClick={() => setSelectedAt(buckets[index - 1]?.at)}>{t('hostAgents.monitoring.olderSample')}</Button>
        <Button type='button' variant='outline' disabled={index === buckets.length - 1} onClick={() => setSelectedAt(buckets[index + 1]?.at)}>{t('hostAgents.monitoring.newerSample')}</Button>
      </div>
      <div aria-live='polite' className='flex flex-col gap-2 text-sm'>
        <p className='font-medium'><AgentStamp value={selectedTime} /></p>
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
                  {metric ? valueOnly ? format(metric.avg) : t('hostAgents.monitoring.aggregate', {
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

function timeX(at: number, start: number, end: number) {
  return plot.pad + Math.max(0, Math.min(1, (at - start) / (end - start))) * (plot.width - 2 * plot.pad);
}

function axisY(value: number, maximum: number) {
  return plot.height - plot.pad - (value / maximum) * (plot.height - 2 * plot.pad);
}
