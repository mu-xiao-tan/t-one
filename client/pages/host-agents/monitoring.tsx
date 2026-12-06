import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type ReactNode } from 'react';
import { RefreshIndicator } from '#components/loading';
import { StatusBadge } from '#components/status-badge';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { ReadFeedback } from '../inventory/feedback.js';
import type { AgentConnection } from './model.js';
import { MonitoringLatest } from './monitoring-live.js';
import { monitoringMetrics, useMonitoring, type MonitoringDays, type MonitoringEvent } from './monitoring-model.js';
import { MonitoringTrend } from './monitoring-trend.js';
import { AgentStamp } from './status.js';
import { HostTelemetryTrends } from './telemetry-history.js';

const ranges = [1, 7, 30] as const;

export function AgentMonitoring({ serverId, connection, heartbeatSnapshot, view = 'all' }: {
  readonly serverId: string;
  readonly connection: AgentConnection;
  readonly heartbeatSnapshot: ReactNode;
  readonly view?: 'all' | 'latest' | 'history';
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const rangeId = useId();
  const [days, setDays] = useState<MonitoringDays>(1);
  const read = useMonitoring(serverId, days, view === 'latest' ? undefined : 'catalog');
  const items = ranges.map((value) => ({ value, label: t('hostAgents.monitoring.days', { count: value }) }));
  const data = read.data;
  return (
    <section aria-labelledby={headingId} className='relative flex min-w-0 flex-col gap-4 border-t pt-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h4 id={headingId} className='text-sm font-semibold'>{t('hostAgents.monitoring.title')}</h4>
        {view !== 'latest' ? (
          <div className='flex flex-wrap items-center gap-2'>
            <FieldLabel htmlFor={rangeId}>{t('hostAgents.monitoring.range')}</FieldLabel>
            <Select<MonitoringDays> items={items} value={days} onValueChange={(value) => { if (value !== null) setDays(value); }}>
              <SelectTrigger id={rangeId} aria-label={t('hostAgents.monitoring.range')}><SelectValue /></SelectTrigger>
              <SelectContent><SelectGroup>{items.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
            </Select>
          </div>
        ) : null}
      </div>
      {read.error || !data ? <ReadFeedback identity={read.path} error={read.error} retry={read.reload} /> : null}
      {view !== 'history' && !data?.live ? heartbeatSnapshot : null}
      {data ? (
        <>
          {read.error ? <p className='text-sm text-muted-foreground'>{t('listFeedback.refreshFailed')}</p> : null}
          <RefreshIndicator pending={read.loading} identity={read.path} />
          {view !== 'latest' ? <MonitoringTrend key={days} days={days} historical={data.historical} windowEnd={data.windowEnd} windows={data.os === 'windows'} /> : null}
          {view !== 'latest' && data.telemetryHistory ? <HostTelemetryTrends serverId={serverId} days={days} choices={data.telemetryHistory.choices} /> : null}
          {view !== 'history' ? <MonitoringLatest live={data.live} policy={data.policy} connection={connection} refreshFailed={Boolean(read.error)} windows={data.os === 'windows'} /> : null}
          {view !== 'latest' ? <MonitoringEvents events={data.events} /> : null}
        </>
      ) : null}
    </section>
  );
}

function MonitoringEvents({ events }: { readonly events: readonly MonitoringEvent[] }) {
  const { t } = useTranslation();
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className='flex min-w-0 flex-col gap-2'>
      <h5 id={headingId} className='text-sm font-semibold'>{t('hostAgents.monitoring.events')}</h5>
      {events.length ? (
        <ul className='divide-y rounded-md border'>
          {events.map((event) => {
            const key = event.key;
            const label = key === 'offline' ? t('hostAgents.monitoring.eventHeartbeat')
              : key === 'cpu' || key === 'memory' || key === 'disk' ? t(monitoringMetrics[key])
                : key.startsWith('process:') ? t('hostAgents.monitoring.eventProcess', { name: key.slice('process:'.length) })
                  : key.startsWith('probe:') ? t('hostAgents.monitoring.eventProbe', { url: key.slice('probe:'.length) })
                    : t('hostAgents.monitoring.unknown');
            return (
              <li key={event.id} className='flex flex-wrap items-center justify-between gap-x-4 gap-y-1 p-3 text-sm'>
                <div className='flex min-w-0 flex-wrap items-center gap-2'>
                  <StatusBadge size='sm' tone={event.state === 'fault' ? 'warning' : 'success'}>{t(`hostAgents.monitoring.eventState.${event.state}`)}</StatusBadge>
                  <span className='min-w-0 wrap-anywhere'>{label}</span>
                </div>
                <span className='text-muted-foreground'><AgentStamp value={new Date(event.at).toISOString()} /></span>
              </li>
            );
          })}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.eventsEmpty')}</p>}
    </section>
  );
}
