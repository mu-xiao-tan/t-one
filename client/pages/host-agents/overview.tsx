import { useTranslation } from '@nocobase/i18n/client';
import { Plus } from 'lucide-react';
import { useRef, useState } from 'react';
import { Link, Outlet } from 'react-router';
import { Loading } from '#components/loading';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import type { MonitoringRange } from '../../../shared/monitoring-window.js';
import { AccessFeedback, ReadFeedback } from '../inventory/feedback.js';
import { useInventoryAccess } from '../inventory/model.js';
import { chartLimit, useAgentCharts, type AgentChart } from './chart-preferences.js';
import { monitoringMetrics, useMonitoring } from './monitoring-model.js';
import { MonitoringRangePicker } from './monitoring-range.js';
import { MonitoringTrend } from './monitoring-trend.js';
import { useBoundServers, type BoundServer } from './bound-servers.js';
import { TelemetryTrend } from './telemetry-history.js';
import { isTelemetryKey, telemetrySourceLabel, telemetrySources } from './telemetry-sources.js';

export default function AgentOverviewPage() {
  const { t } = useTranslation();
  const view = useInventoryAccess('servers', 'view');
  const bound = useBoundServers(view.can);
  const preferences = useAgentCharts();
  const [write, setWrite] = useState<'busy' | 'error'>();
  const removingRef = useRef(false);
  const servers = bound.servers;
  const chartServers = servers?.filter(({ os }) => os === 'linux' || os === 'windows');
  const atLimit = preferences.charts.length >= chartLimit;
  const canAdd = view.can && preferences.loaded && !atLimit && Boolean(chartServers?.length);

  async function remove(id: string) {
    if (removingRef.current) return;
    removingRef.current = true;
    setWrite('busy');
    try {
      await preferences.change((charts) => charts.filter((chart) => chart.id !== id));
      setWrite(undefined);
    } catch {
      setWrite('error');
    } finally {
      removingRef.current = false;
    }
  }

  return (
    <PageContainer>
      <PageHeader eyebrow={t('hostAgents.workspace.group')} title={t('hostAgents.workspace.overview')} description={t('hostAgents.workspace.overviewHint')}
        actions={canAdd ? <Button nativeButton={false} render={<Link to='/agents/charts/new' />}><Plus aria-hidden='true' />{t('hostAgents.workspace.addChart')}</Button> : null} />
      {!view.can ? <AccessFeedback access={view} /> : !servers ? <ReadFeedback error={bound.error} retry={bound.reload} identity={bound.path} />
        : !preferences.loaded ? <Loading className='min-h-24' /> : (
          <>
            {write === 'error' ? <Alert variant='destructive'><AlertDescription>{t('hostAgents.workspace.saveFailed')}</AlertDescription></Alert> : null}
            {!chartServers?.length ? <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.noChartServers')}</p>
              : atLimit ? <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.chartLimit', { count: chartLimit })}</p>
                : !preferences.charts.length ? <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.noCharts')}</p> : null}
            <div className='grid min-w-0 gap-4 xl:grid-cols-2'>
              {preferences.charts.map((chart) => <ChartCard key={`${chart.id}:${chart.serverId}:${chart.metric}:${'range' in chart ? chart.range.join('/') : chart.days}`} chart={chart} server={chartServers?.find(({ id }) => id === chart.serverId)}
                canEdit={Boolean(chartServers?.length)} busy={write === 'busy'} remove={() => void remove(chart.id)} />)}
            </div>
          </>
        )}
      <Outlet context={{ bound, preferences, view }} />
    </PageContainer>
  );
}

function ChartCard({ chart, server, canEdit, busy, remove }: {
  readonly chart: AgentChart;
  readonly server?: BoundServer;
  readonly canEdit: boolean;
  readonly busy: boolean;
  readonly remove: () => void;
}) {
  const { t } = useTranslation();
  const telemetry = isTelemetryKey(chart.metric) ? chart.metric : undefined;
  const [range, setRange] = useState<MonitoringRange>(() => 'range' in chart ? chart.range : chart.days);
  const read = useMonitoring(chart.serverId, range, telemetry, Boolean(server));
  const windows = server?.os === 'windows';
  const history = read.data?.telemetryHistory;
  const metric = isTelemetryKey(chart.metric) ? undefined : chart.metric;
  const source = telemetry ? (telemetrySources(history?.choices ?? [], read.data?.live?.telemetry, windows)
    .find(({ key }) => key === telemetry) ?? { key: telemetry }) : undefined;
  const label = source ? telemetrySourceLabel(t, source) : t(windows && metric === 'cpu' ? 'agentTelemetry.windowsCpu' : monitoringMetrics[metric ?? 'cpu']);
  const title = server ? t('hostAgents.workspace.chartTitle', { server: server.name || server.id, metric: label }) : label;
  return (
    <Card className='min-w-0'>
      <CardHeader>
        <CardTitle className='min-w-0 wrap-anywhere'>{title}</CardTitle>
        <CardAction><RowActions label={t('hostAgents.workspace.chartActions', { chart: title })} actions={[
          canEdit && { key: 'edit', label: t('hostAgents.workspace.editChart'), disabled: busy, render: <Link to={`/agents/charts/${chart.id}/edit`} /> },
          { key: 'remove', label: t('hostAgents.workspace.removeChart'), disabled: busy, onClick: remove },
        ]} /></CardAction>
      </CardHeader>
      <CardContent className='space-y-3'>
        {server ? <MonitoringRangePicker value={range} onChange={setRange} /> : null}
        {!server ? <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.chartUnavailable')}</p>
          : read.error || !read.data ? <ReadFeedback error={read.error} retry={read.reload} identity={read.path} /> : (
            <div className='space-y-3'>
              {source ? <TelemetryTrend key={read.path} source={source} points={history?.points} windowStart={read.data.windowStart} windowEnd={read.data.windowEnd} />
                : <MonitoringTrend key={read.path} historical={read.data.historical} windowStart={read.data.windowStart} windowEnd={read.data.windowEnd} metric={metric} windows={windows} />}
              <RecordLink className='text-sm' to={`/agents/monitoring?${new URLSearchParams({ server: server.id })}`}>{t('agentTelemetry.openServer')}</RecordLink>
            </div>
          )}
      </CardContent>
    </Card>
  );
}
