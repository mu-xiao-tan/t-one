import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, useMemo, useState } from 'react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { useListData } from '#hooks/use-list-data';
import { dockerProjectKey } from '../../../shared/agent-docker-project.js';
import { monitoringRangeQuery, type MonitoringRange, type MonitoringWindow } from '../../../shared/monitoring-window.js';
import { useAgentRefresh, type WithData } from '../host-agents/model.js';
import type { MonitoringAggregate } from '../host-agents/monitoring-model.js';
import { MonitoringRangePicker } from '../host-agents/monitoring-range.js';
import { TelemetryLineChart } from '../host-agents/monitoring-trend.js';
import { ReadFeedback } from '../inventory/feedback.js';
import type { DockerObservedRow } from './container.js';

const metricKeys = ['running', 'stopped', 'unhealthy'] as const;
type Metric = typeof metricKeys[number];
type ProjectPoint = { at: number; spanSeconds: number } & Record<Metric, MonitoringAggregate | null>;
type ProjectHistory = MonitoringWindow & { points: ProjectPoint[] };

export function DockerProjectTrend({ path, rows, historicalProjects = [] }: {
  readonly path: string;
  readonly rows: readonly DockerObservedRow[];
  readonly historicalProjects?: readonly string[];
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const [project, setProject] = useState<string>();
  const [range, setRange] = useState<MonitoringRange>(1);
  const choices = [...new Set([...rows.map(dockerProjectKey), ...historicalProjects, ...(project ? [project] : [])])].sort();
  const items = choices.map((key) => ({ value: key, label: t(`agentDocker.trend.${key.startsWith('compose:') ? 'compose' : 'container'}`, { name: key.slice(key.indexOf(':') + 1) }) }));
  const current = project ?? choices[0];
  return <section aria-labelledby={headingId} className='min-w-0 space-y-3'>
    <div className='flex flex-wrap items-center justify-between gap-2'>
      <h2 id={headingId} className='text-base font-semibold'>{t('agentDocker.trend.title')}</h2>
      {current ? <div className='flex min-w-0 flex-wrap items-center gap-2'>
        <Select items={items} value={current} onValueChange={(value) => { if (value) setProject(value); }}>
          <SelectTrigger aria-label={t('agentDocker.trend.project')} className='max-w-full min-w-0'>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value} className='wrap-anywhere'>{item.label}</SelectItem>)}</SelectContent>
        </Select>
        <MonitoringRangePicker value={range} onChange={setRange} />
      </div> : null}
    </div>
    {current ? <DockerTrendHistory path={path} project={current} range={range} /> : <p className='text-sm text-muted-foreground'>{t('agentDocker.trend.noProjects')}</p>}
  </section>;
}

function DockerTrendHistory({ path, project, range }: { readonly path: string; readonly project: string; readonly range: MonitoringRange }) {
  const identity = useAuthorizationRevision();
  const params = monitoringRangeQuery(range);
  params.set('project', project);
  const url = `${path}/trend?${params}`;
  const read = useListData<WithData<ProjectHistory>>(url, { identity });
  useAgentRefresh(typeof range === 'number' && !read.error, read.reload, 30_000);
  if (read.error || !read.data) return <ReadFeedback identity={url} error={read.error} retry={read.reload} />;
  return <DockerTrendChart key={url} history={read.data.data} />;
}

function DockerTrendChart({ history }: { readonly history: ProjectHistory }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const numbers = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }), [locale]);
  const points = useMemo(() => history.points.map(({ at, spanSeconds, ...values }) => ({
    at, spanSeconds, metrics: metricKeys.map((key) => values[key]),
  })), [history.points]);
  const maximum = points.reduce((largest, { metrics }) => Math.max(largest, ...metrics.map((value) => value?.max ?? 0)), 1);
  return <TelemetryLineChart points={points} windowStart={history.windowStart} windowEnd={history.windowEnd} maximum={maximum}
    series={metricKeys.map((key, index) => ({ index, label: t(`agentDocker.trend.${key}`) }))}
    label={t('agentDocker.trend.chart')} empty={t('agentDocker.trend.empty')} hint={t('agentDocker.trend.hint')}
    format={(value) => numbers.format(value)} />;
}
