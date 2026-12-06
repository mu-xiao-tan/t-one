import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId } from 'react';
import { StatusBadge } from '#components/status-badge';
import type { AgentConnection } from './model.js';
import { monitoringMetrics, type MonitoringLive, type MonitoringPolicy, type MonitoringProbe, type MonitoringProcess } from './monitoring-model.js';
import { AgentStamp } from './status.js';
import { useTelemetryFormat } from './telemetry-format.js';

export function MonitoringLatest({ live, policy, connection, windowEnd, refreshFailed, windows, showSystemDisk }: {
  readonly live: MonitoringLive | null;
  readonly policy: MonitoringPolicy;
  readonly connection: AgentConnection;
  readonly windowEnd: number;
  readonly refreshFailed: boolean;
  readonly windows: boolean;
  readonly showSystemDisk: boolean;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const headingId = useId();
  const offline = connection === 'offline';
  const pending = connection === 'pending';
  const stale = live !== null && (offline || live.stale || refreshFailed);
  return (
    <section aria-labelledby={headingId} className='flex min-w-0 flex-col gap-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <h5 id={headingId} className='text-sm font-semibold'>{t('hostAgents.monitoring.latest')}</h5>
        {offline ? <StatusBadge size='sm' tone='warning'>{t('hostAgents.connection.offline')}</StatusBadge> : null}
        {stale ? <StatusBadge size='sm' tone='warning'>{t('hostAgents.monitoring.stale')}</StatusBadge> : null}
      </div>
      {pending ? <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.pending')}</p> : null}
      {live ? (
        <>
          <dl className='flex flex-wrap gap-x-6 gap-y-2 text-sm'>
            <div>
              <dt className='text-muted-foreground'>{t('hostAgents.monitoring.collectedAt')}</dt>
              <dd><AgentStamp value={new Date(live.at).toISOString()} /></dd>
            </div>
            <div>
              <dt className='text-muted-foreground'>{t('hostAgents.monitoring.receivedAt')}</dt>
              <dd><AgentStamp value={new Date(live.receivedAt).toISOString()} /></dd>
            </div>
            <div>
              <dt className='text-muted-foreground'>{t('agentTelemetry.dataAge')}</dt>
              <dd>{relativeAge(locale, windowEnd - live.at)}</dd>
            </div>
          </dl>
          {live.revision !== policy.revision ? <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.previousPolicy')}</p> : null}
          <LiveResources resources={live.resources} windows={windows} showSystemDisk={showSystemDisk} />
        </>
      ) : !pending ? <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.noReport')}</p> : null}
    </section>
  );
}

function relativeAge(locale: string, ageMs: number) {
  const seconds = Math.floor(Math.max(ageMs, 0) / 1_000);
  const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
  if (seconds < 60) return format.format(-seconds, 'second');
  if (seconds < 3_600) return format.format(-Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return format.format(-Math.floor(seconds / 3_600), 'hour');
  return format.format(-Math.floor(seconds / 86_400), 'day');
}

export function MonitoringHealth({ live, policy }: { readonly live: MonitoringLive | null; readonly policy: MonitoringPolicy }) {
  const { t } = useTranslation();
  return (
    <details className='min-w-0 space-y-3 rounded-md border p-3'>
      <summary className='cursor-pointer text-sm font-medium'>{t('agentTelemetry.resourcesAndHealth')}</summary>
      <div className='grid min-w-0 gap-3 md:grid-cols-2'>
        <TrackedProcesses policy={policy} live={live} />
        <ProbeResults policy={policy} live={live} />
      </div>
      {live ? (
        <div className='flex flex-col gap-2'>
          {!live.processes.complete ? <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.incompleteProcesses')}</p> : null}
          <div className='grid min-w-0 gap-3 md:grid-cols-2'>
            <ProcessRanking kind='cpu' rows={live.processes.cpu} />
            <ProcessRanking kind='memory' rows={live.processes.memory} />
          </div>
        </div>
      ) : null}
    </details>
  );
}

function LiveResources({ resources, windows, showSystemDisk }: {
  readonly resources: MonitoringLive['resources'];
  readonly windows: boolean;
  readonly showSystemDisk: boolean;
}) {
  const { t } = useTranslation();
  const format = useTelemetryFormat();
  const metrics = [['cpu', resources?.cpuPercent], ['memory', resources?.memoryPercent], ['disk', resources?.rootDiskPercent]] as const;
  return (
    <dl className='grid gap-2 text-sm sm:grid-cols-2 lg:grid-cols-3'>
      {metrics.filter(([key]) => key !== 'disk' || showSystemDisk).map(([metric, value]) => (
        <div key={metric} className='min-w-0 rounded-md border p-3'>
          <dt className='text-muted-foreground'>{t(windows && metric === 'cpu' ? 'agentTelemetry.windowsCpu' : monitoringMetrics[metric])}</dt>
          <dd className='font-medium tabular-nums'>{format.percent(value)}</dd>
        </div>
      ))}
    </dl>
  );
}

function TrackedProcesses({ policy, live }: { readonly policy: MonitoringPolicy; readonly live: MonitoringLive | null }) {
  const { t } = useTranslation();
  const states = new Map(live?.processes.tracked.map(({ name, state }) => [name, state]));
  return (
    <div className='flex min-w-0 flex-col gap-2 rounded-md border p-3'>
      <h6 className='text-sm font-medium'>{t('hostAgents.monitoring.trackedProcesses')}</h6>
      {policy.processNames.length ? (
        <ul className='flex flex-col gap-2 text-sm'>
          {policy.processNames.map((name) => {
            const state = states.get(name) ?? 'unknown';
            return (
              <li key={name} className='flex flex-wrap items-center justify-between gap-x-3 gap-y-1'>
                <span className='min-w-0 wrap-anywhere'>{name}</span>
                <StatusBadge size='sm' tone={state === 'running' ? 'success' : state === 'stopped' ? 'warning' : 'neutral'}>
                  {t(`hostAgents.monitoring.processState.${state}`)}
                </StatusBadge>
              </li>
            );
          })}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.noProcessesConfigured')}</p>}
    </div>
  );
}

function ProbeResults({ policy, live }: { readonly policy: MonitoringPolicy; readonly live: MonitoringLive | null }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const probes = new Map(live?.probes.map((probe) => [probe.url, probe]));
  const latency = new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond', unitDisplay: 'short', maximumFractionDigits: 0 });
  return (
    <div className='flex min-w-0 flex-col gap-2 rounded-md border p-3'>
      <h6 className='text-sm font-medium'>{t('hostAgents.monitoring.probes')}</h6>
      {policy.probeUrls.length ? (
        <ul className='flex flex-col gap-2 text-sm'>
          {policy.probeUrls.map((url) => {
            const probe = probes.get(url);
            return (
              <li key={url} className='flex flex-col gap-1'>
                <span className='wrap-anywhere'>{url}</span>
                <div className='flex flex-wrap items-center gap-2'>
                  <ProbeBadge probe={probe} />
                  <span className='text-muted-foreground tabular-nums'>
                    {t('hostAgents.monitoring.latency', { value: probe?.durationMs == null ? t('hostAgents.monitoring.unknown') : latency.format(probe.durationMs) })}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.noProbesConfigured')}</p>}
    </div>
  );
}

function ProbeBadge({ probe }: { readonly probe?: MonitoringProbe }) {
  const { t } = useTranslation();
  if (probe?.error) return <StatusBadge size='sm' tone='warning'>{t(`hostAgents.monitoring.probeState.${probe.error}`)}</StatusBadge>;
  if (probe?.status == null) return <StatusBadge size='sm'>{t('hostAgents.monitoring.unknown')}</StatusBadge>;
  const healthy = probe.status >= 200 && probe.status < 300;
  return (
    <StatusBadge size='sm' tone={healthy ? 'success' : 'warning'}>
      {t(healthy ? 'hostAgents.monitoring.probeState.healthy' : 'hostAgents.monitoring.probeState.failed', { code: probe.status })}
    </StatusBadge>
  );
}

function ProcessRanking({ rows, kind }: { readonly rows: readonly MonitoringProcess[]; readonly kind: 'cpu' | 'memory' }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 });
  const mib = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  return (
    <div className='flex min-w-0 flex-col gap-2 rounded-md border p-3'>
      <h6 className='text-sm font-medium'>{t(kind === 'cpu' ? 'hostAgents.monitoring.topCpu' : 'hostAgents.monitoring.topRss')}</h6>
      {rows.length ? (
        <ol className='flex flex-col gap-2 text-sm'>
          {rows.map((row) => (
            <li key={row.pid} className='flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1'>
              <span className='min-w-0 wrap-anywhere'>{t('hostAgents.monitoring.processPid', { name: row.name, pid: row.pid })}</span>
              <span className='text-muted-foreground tabular-nums'>
                {kind === 'memory' ? t('hostAgents.monitoring.mib', { value: mib.format(row.rssBytes / 1_048_576) })
                  : row.cpuPercent === null ? t('hostAgents.monitoring.unknown') : percent.format(row.cpuPercent / 100)}
              </span>
            </li>
          ))}
        </ol>
      ) : <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.noRanking')}</p>}
    </div>
  );
}
