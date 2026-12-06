import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type ReactNode } from 'react';
import { RefreshIndicator } from '#components/loading';
import { StatusBadge } from '#components/status-badge';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { ReadFeedback } from '../inventory/feedback.js';
import type { AgentConnection } from './model.js';
import { MonitoringHealth, MonitoringLatest } from './monitoring-live.js';
import { monitoringRanges, monitoringMetrics, useMonitoring, type MonitoringDays, type MonitoringEvent } from './monitoring-model.js';
import { MonitoringTrend } from './monitoring-trend.js';
import { AgentStamp } from './status.js';
import { TelemetryTrendGroup } from './telemetry-history.js';
import { monitoringRangeLabel, telemetryCategory, telemetrySources, type TelemetryCategory } from './telemetry-sources.js';

const groups = ['volume', 'network', 'load', 'disk', 'process'] as const satisfies readonly TelemetryCategory[];

export function AgentMonitoring({ serverId, connection, heartbeatSnapshot }: {
  readonly serverId: string;
  readonly connection: AgentConnection;
  readonly heartbeatSnapshot: ReactNode;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const rangeId = useId();
  const [days, setDays] = useState<MonitoringDays>(1);
  const read = useMonitoring(serverId, days, 'catalog');
  const items = monitoringRanges.map((value) => ({ value, label: monitoringRangeLabel(t, value) }));
  const data = read.data;
  const latest = data?.live?.telemetry;
  const windows = data?.os === 'windows';
  const sources = telemetrySources(data?.telemetryHistory?.choices ?? [], latest, windows);
  const volumeHistory = sources.some(({ key }) => telemetryCategory(key) === 'volume');
  return (
    <section aria-labelledby={headingId} className='relative flex min-w-0 flex-col gap-4 border-t pt-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h4 id={headingId} className='text-sm font-semibold'>{t('hostAgents.monitoring.title')}</h4>
        <div className='flex flex-wrap items-center gap-2'>
          <FieldLabel htmlFor={rangeId}>{t('hostAgents.monitoring.range')}</FieldLabel>
          <Select<MonitoringDays> items={items} value={days} onValueChange={(value) => { if (value !== null) setDays(value); }}>
            <SelectTrigger id={rangeId}><SelectValue /></SelectTrigger>
            <SelectContent><SelectGroup>{items.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectGroup></SelectContent>
          </Select>
        </div>
      </div>
      {read.error || !data ? <ReadFeedback identity={read.path} error={read.error} retry={read.reload} /> : null}
      {!data?.live ? heartbeatSnapshot : null}
      {data ? (
        <>
          {read.error ? <p className='text-sm text-muted-foreground'>{t('listFeedback.refreshFailed')}</p> : null}
          <RefreshIndicator pending={read.loading} identity={read.path} />
          <MonitoringLatest live={data.live} policy={data.policy} connection={connection} windowEnd={data.windowEnd}
            refreshFailed={Boolean(read.error)} windows={windows} showSystemDisk={!latest?.volumes.length} />
          <MonitoringTrend key={days} days={days} historical={data.historical} windowEnd={data.windowEnd} windows={windows} showSystemDisk={!volumeHistory} />
        </>
      ) : null}
      <div hidden={!data} className='min-w-0 space-y-4'>
        {groups.map((category) => <TelemetryTrendGroup key={category} serverId={serverId} days={days} category={category}
          sources={sources.filter(({ key }) => telemetryCategory(key) === category)} latest={latest} windows={windows} />)}
      </div>
      {data ? (
        <>
          <MonitoringHealth live={data.live} policy={data.policy} />
          <MonitoringEvents events={data.events} />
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
                    : key.startsWith('check:') ? t('agentChecks.title') : t('hostAgents.monitoring.unknown');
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
