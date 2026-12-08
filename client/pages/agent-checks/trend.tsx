import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { monitoringRangeQuery, type MonitoringRange, type MonitoringWindow } from '../../../shared/monitoring-window.js';
import { MonitoringRangePicker } from '../host-agents/monitoring-range.js';
import { TelemetryLineChart } from '../host-agents/monitoring-trend.js';
import { ReadFeedback } from '../inventory/feedback.js';
import { checkPath, useCheckRead, type Check, type CheckBucket, type CheckRecipient, type WithData } from './model.js';

type TrendPoint = Pick<CheckBucket, 'bucketSeconds' | 'success' | 'failure' | 'unknown' | 'duration'> & { at: number };
type TrendHistory = MonitoringWindow & { points: TrendPoint[] };

export function CheckTrendOverview({ checks }: { readonly checks: readonly Check[] }) {
  const { t } = useTranslation();
  const titleId = useId();
  const [chosen, setChosen] = useState<{ checkId: string; agentId?: string }>();
  const check = checks.find(({ id }) => id === chosen?.checkId) ?? checks[0];
  if (!check) return null;
  const chosenAgent = chosen && chosen.checkId === check.id ? chosen.agentId : undefined;
  const agent = check.recipients.find(({ id }) => id === chosenAgent) ?? check.recipients[0];
  return <section aria-labelledby={titleId} className='min-w-0 space-y-3'>
    <h2 id={titleId} className='text-sm font-semibold'>{t('agentChecks.trend.title')}</h2>
    <div className='grid min-w-0 gap-3 sm:grid-cols-2'>
      <CheckTrendSelect label={t('agentChecks.trend.check')} value={check.id}
        items={checks.map(({ id, label }) => ({ value: id, label }))} onChange={(checkId) => setChosen({ checkId })} />
      {agent ? <CheckTrendAgentSelect agents={check.recipients} value={agent.id} onChange={(agentId) => setChosen({ checkId: check.id, agentId })} /> : null}
    </div>
    <CheckTrendHistory path={agent ? `${checkPath(check.id)}/agents/${encodeURIComponent(agent.id)}` : undefined} />
  </section>;
}

export function CheckTrendAgentSelect({ agents, value, onChange }: {
  readonly agents: readonly CheckRecipient[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}) {
  const { t } = useTranslation();
  return <CheckTrendSelect label={t('agentChecks.trend.agent')} value={value} onChange={onChange}
    items={agents.map(({ id, name }) => ({ value: id, label: name || id }))} />;
}

export function CheckTrendSelect({ label, items, value, onChange }: {
  readonly label: string;
  readonly items: { value: string; label: string }[];
  readonly value: string;
  readonly onChange: (id: string) => void;
}) {
  const id = useId();
  return <div className='flex min-w-0 flex-col gap-2'>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Select items={items} value={value} onValueChange={(next) => { if (next !== null) onChange(next); }}>
      <SelectTrigger id={id} className='w-full'><SelectValue /></SelectTrigger>
      <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
    </Select>
  </div>;
}

export function CheckTrendHistory({ path, compact = false }: { readonly path?: string; readonly compact?: boolean }) {
  const { t } = useTranslation();
  const [range, setRange] = useState<MonitoringRange>(1);
  const url = path ? `${path}/trend?${monitoringRangeQuery(range)}` : '';
  const read = useCheckRead<WithData<TrendHistory>>(url, Boolean(path), typeof range === 'number');
  if (!path) return <p className='text-sm text-muted-foreground'>{t('agentChecks.trend.noAgents')}</p>;
  return <div className='@container/check-trend min-w-0 space-y-3'>
    {!compact ? <MonitoringRangePicker value={range} onChange={setRange} /> : null}
    {read.error || !read.data ? <ReadFeedback error={read.error} retry={read.reload} identity={url} /> : <CheckTrendCharts history={read.data.data} compact={compact} />}
  </div>;
}

const scalar = (value: number, count: number) => ({ avg: value, min: value, max: value, count });

function CheckTrendCharts({ history, compact }: { readonly history: TrendHistory; readonly compact: boolean }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const { windowStart, windowEnd } = history;
  if (!history.points.length) return <p className='text-sm text-muted-foreground'>{t('agentChecks.trend.empty')}</p>;
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const milliseconds = new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond', unitDisplay: 'short', maximumFractionDigits: 1 });
  const status = [];
  const duration = [];
  let maximum = 1;
  for (const { at, bucketSeconds: spanSeconds, success, failure, unknown, duration: elapsed } of history.points) {
    const count = success + failure + unknown;
    status.push({ at, spanSeconds, metrics: [success, failure, unknown].map((value) => scalar(value * 100 / count, count)) });
    if (!compact) {
      duration.push({ at, spanSeconds, metrics: [elapsed.avg, elapsed.min, elapsed.max].map((value) => scalar(value, count)) });
      maximum = Math.max(maximum, elapsed.max);
    }
  }
  const empty = t('agentChecks.trend.empty');
  const hint = t('agentChecks.trend.hint');
  return <div className='grid min-w-0 gap-3 @4xl/check-trend:grid-cols-2'>
    <TelemetryLineChart points={status} windowStart={windowStart} windowEnd={windowEnd} maximum={100}
      series={['success', 'failure', 'unknown'].map((key, index) => ({ index, label: t(`agentChecks.trend.${key}`) }))}
      label={t('agentChecks.trend.status')} empty={empty} hint={hint} format={(value) => percent.format(value / 100)} valueOnly compact={compact} />
    {!compact ? <TelemetryLineChart points={duration} windowStart={windowStart} windowEnd={windowEnd} maximum={maximum}
      series={['average', 'minimum', 'maximum'].map((key, index) => ({ index, label: t(`agentChecks.trend.${key}`) }))}
      label={t('agentChecks.trend.duration')} empty={empty} hint={hint} format={(value) => milliseconds.format(value)} valueOnly /> : null}
  </div>;
}
