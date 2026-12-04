import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, useMemo, useState } from 'react';
import { Button } from '#components/ui/button';
import { monitoringMetricKeys, monitoringMetrics, type MonitoringBucket, type MonitoringDays, type MonitoringMetric } from './monitoring-model.js';
import { AgentStamp } from './status.js';

const strokes = [
  { color: 'var(--chart-1)', dash: undefined },
  { color: 'var(--chart-2)', dash: '7 4' },
  { color: 'var(--chart-4)', dash: '2 4' },
] as const;

const plot = { width: 800, height: 120, pad: 4 };
const dayMs = 86_400_000;

export function MonitoringTrend({ historical, days, windowEnd, metric }: {
  readonly historical: readonly MonitoringBucket[];
  readonly days: MonitoringDays;
  readonly windowEnd: number;
  readonly metric?: MonitoringMetric;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const titleId = useId();
  const descriptionId = useId();
  const [selectedAt, setSelectedAt] = useState<number>();
  const start = windowEnd - days * dayMs;
  const { buckets, series } = useMemo(() => {
    const keys = metric ? [metric] : monitoringMetricKeys;
    const buckets = historical.filter((bucket) => keys.some((key) => bucket[key] !== null));
    const series = keys.map((key) => {
      let path = '';
      let previousEnd: number | undefined;
      for (const bucket of buckets) {
        const metric = bucket[key];
        if (!metric) {
          previousEnd = undefined;
          continue;
        }
        const point = `${timeX(bucket.at, start, windowEnd).toFixed(2)} ${percentY(metric.avg).toFixed(2)}`;
        // A zero-length segment with a round cap makes single samples visible without bridging gaps.
        path += previousEnd === bucket.at ? `L${point}` : `M${point}h0`;
        previousEnd = bucket.at + bucket.spanSeconds * 1_000;
      }
      return { key, path, stroke: strokes[monitoringMetricKeys.indexOf(key)] };
    });
    return { buckets, series };
  }, [historical, metric, start, windowEnd]);
  const selection = buckets.findIndex((bucket) => bucket.at === selectedAt);
  const index = selection === -1 ? buckets.length - 1 : selection;
  const bucket = buckets[index];
  if (!bucket) return <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.historyEmpty')}</p>;
  const selectedX = timeX(bucket.at, start, windowEnd);
  const selectedTime = new Date(bucket.at).toISOString();
  const sampleDate = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' });
  const axisDate = new Intl.DateTimeFormat(locale, days === 1
    ? { month: 'short', day: 'numeric', hour: 'numeric', minute: 'numeric' }
    : { month: 'short', day: 'numeric' });
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });

  return (
    <figure className='flex min-w-0 flex-col gap-3 rounded-md border p-3'>
      <figcaption className='flex flex-col gap-1'>
        <span id={titleId} className='text-sm font-medium'>{t('hostAgents.monitoring.chartTitle')}</span>
        <span id={descriptionId} className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.chartHint')}</span>
      </figcaption>
      <div className='grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1'>
        <div aria-hidden='true' className='flex flex-col justify-between text-right text-sm tabular-nums text-muted-foreground'>
          {[1, 0.5, 0].map((value) => <span key={value}>{percent.format(value)}</span>)}
        </div>
        <svg role='img' aria-labelledby={titleId} aria-describedby={descriptionId} viewBox={`0 0 ${plot.width} ${plot.height}`} preserveAspectRatio='none' className='block h-32 w-full'>
          {[0, 50, 100].map((value) => (
            <line key={value} x1={0} x2={plot.width} y1={percentY(value)} y2={percentY(value)} className='stroke-border' vectorEffect='non-scaling-stroke' />
          ))}
          <line x1={selectedX} x2={selectedX} y1={0} y2={plot.height} className='stroke-muted-foreground/60' vectorEffect='non-scaling-stroke' />
          {series.map(({ key, path, stroke }) => (
            <path key={key} d={path} fill='none' stroke={stroke.color} strokeDasharray={stroke.dash} strokeWidth={2} strokeLinecap='round' vectorEffect='non-scaling-stroke' />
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
          {series.map(({ key, stroke }) => {
            const metric = bucket[key];
            return (
              <div key={key} className='min-w-0'>
                <dt className='flex items-center gap-2'>
                  <svg aria-hidden='true' width='20' height='8' className='shrink-0'><line x1='1' x2='19' y1='4' y2='4' stroke={stroke.color} strokeDasharray={stroke.dash} strokeWidth={2} /></svg>
                  {t(monitoringMetrics[key])}
                </dt>
                <dd className='wrap-anywhere text-muted-foreground tabular-nums'>
                  {metric ? t('hostAgents.monitoring.aggregate', {
                    avg: percent.format(metric.avg / 100),
                    min: percent.format(metric.min / 100),
                    max: percent.format(metric.max / 100),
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

function percentY(value: number) {
  return plot.height - plot.pad - (value / 100) * (plot.height - 2 * plot.pad);
}
