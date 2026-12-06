import { createUuid } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useRef, useState } from 'react';
import { useOutletContext, useParams } from 'react-router';
import { FeedbackForm } from '#components/feedback-form';
import { Loading } from '#components/loading';
import { PendingButton } from '#components/pending-button';
import { RouteDialog } from '#components/route-dialog';
import { useRouteOverlay } from '#components/use-route-overlay';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { AccessFeedback, OverlayCancel, ReadFeedback } from '../inventory/feedback.js';
import type { useInventoryAccess } from '../inventory/model.js';
import { chartLimit, type AgentChart, type useAgentCharts } from './chart-preferences.js';
import { monitoringMetricKeys, monitoringMetrics, monitoringRanges, useMonitoring, type MonitoringDays } from './monitoring-model.js';
import type { BoundServer, useBoundServers } from './bound-servers.js';
import { isTelemetryKey, monitoringRangeLabel, telemetrySourceLabel, telemetrySources } from './telemetry-sources.js';
import { BoundServerSelect } from './workspace.js';

export default function AgentChartEditor() {
  const { t } = useTranslation();
  const { chartId } = useParams();
  const { bound, preferences, view } = useOutletContext<{
    readonly bound: ReturnType<typeof useBoundServers>;
    readonly preferences: ReturnType<typeof useAgentCharts>;
    readonly view: ReturnType<typeof useInventoryAccess>;
  }>();
  const title = t(chartId ? 'hostAgents.workspace.editChart' : 'hostAgents.workspace.addChart');
  const chart = preferences.charts.find(({ id }) => id === chartId);
  const servers = bound.servers?.filter(({ os }) => os === 'linux' || os === 'windows');
  let body;
  if (!view.can) body = <AccessFeedback access={view} />;
  else if (!servers) body = <ReadFeedback error={bound.error} retry={bound.reload} identity={bound.path} />;
  else if (!preferences.loaded) body = <Loading className='min-h-24' />;
  else if (chartId && !chart) body = <p>{t('hostAgents.workspace.chartMissing')}</p>;
  else if (!servers.length) body = <p>{t('hostAgents.workspace.noChartServers')}</p>;
  else if (!chartId && preferences.charts.length >= chartLimit) body = <p>{t('hostAgents.workspace.chartLimit', { count: chartLimit })}</p>;
  else return <ChartForm key={chartId ?? 'new'} title={title} chart={chart} servers={servers} change={preferences.change} />;
  return <RouteDialog title={title} footer={<OverlayCancel />}>{body}</RouteDialog>;
}

function ChartForm({ title, chart, servers, change }: {
  readonly title: string;
  readonly chart?: AgentChart;
  readonly servers: readonly BoundServer[];
  readonly change: ReturnType<typeof useAgentCharts>['change'];
}) {
  const { t } = useTranslation();
  const formId = useId();
  const metricId = useId();
  const rangeId = useId();
  const [saved] = useState(() => ({ serverId: chart?.serverId ?? '', metric: chart?.metric ?? 'cpu', days: chart?.days ?? 1 }));
  const [values, setValues] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const savingRef = useRef(false);
  const server = servers.find(({ id }) => id === values.serverId);
  const catalog = useMonitoring(values.serverId, values.days, 'catalog', Boolean(server));
  const windows = server?.os === 'windows';
  const sources = telemetrySources(catalog.data?.telemetryHistory?.choices ?? [], catalog.data?.live?.telemetry, windows);
  const metrics = [
    ...monitoringMetricKeys.map((value) => ({ value, label: t(windows && value === 'cpu' ? 'agentTelemetry.windowsCpu' : monitoringMetrics[value]) })),
    ...sources.map((source) => ({ value: source.key, label: telemetrySourceLabel(t, source) })),
  ];
  if (isTelemetryKey(values.metric) && !metrics.some(({ value }) => value === values.metric)) {
    metrics.push({ value: values.metric, label: t('agentTelemetry.sourceUnavailable', { metric: telemetrySourceLabel(t, { key: values.metric }) }) });
  }
  const days = monitoringRanges.map((value) => ({ value, label: monitoringRangeLabel(t, value) }));

  async function save(close: () => Promise<void>) {
    if (savingRef.current || !server) return;
    savingRef.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const next = { ...values, id: chart?.id ?? createUuid() };
      await change((current) => {
        if (chart && !current.some(({ id }) => id === chart.id)) throw new Error('Chart was removed.');
        return chart ? current.map((item) => item.id === chart.id ? next : item) : [...current, next];
      });
      savingRef.current = false;
      await close();
    } catch {
      setFailed(true);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <RouteDialog title={title} className='sm:max-w-md' beforeClose={() => !savingRef.current} footer={<>
      <OverlayCancel disabled={busy} />
      <PendingButton type='submit' form={formId} busy={busy} disabled={!server}>{t('settings.save')}</PendingButton>
    </>}>
      <ChartFeedbackForm id={formId} values={() => values} savedValues={saved} submitting={busy} save={save} failed={failed}>
      <fieldset disabled={busy} className='space-y-4'>
        <BoundServerSelect servers={servers} value={server?.id ?? null} onValueChange={(serverId) => {
          if (values.serverId !== serverId) setValues({ ...values, serverId, metric: isTelemetryKey(values.metric) ? 'cpu' : values.metric });
        }} />
        <div className='flex flex-col gap-2'>
          <FieldLabel htmlFor={rangeId}>{t('hostAgents.monitoring.range')}</FieldLabel>
          <Select<MonitoringDays> items={days} value={values.days} onValueChange={(range) => { if (range !== null) setValues({ ...values, days: range }); }}>
            <SelectTrigger id={rangeId} className='w-full'><SelectValue /></SelectTrigger>
            <SelectContent>{days.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <div className='flex flex-col gap-2'>
          <FieldLabel htmlFor={metricId}>{t('hostAgents.workspace.metric')}</FieldLabel>
          <Select<AgentChart['metric']> items={metrics} value={values.metric} onValueChange={(metric) => { if (metric !== null) setValues({ ...values, metric }); }}>
            <SelectTrigger id={metricId} className='w-full'><SelectValue /></SelectTrigger>
            <SelectContent>{metrics.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>
          {server && (catalog.error || !catalog.data) ? <ReadFeedback error={catalog.error} retry={catalog.reload} identity={catalog.path} /> : null}
        </div>
      </fieldset>
      </ChartFeedbackForm>
    </RouteDialog>
  );
}

function ChartFeedbackForm({ save, failed, ...props }: Omit<React.ComponentProps<typeof FeedbackForm>, 'onSubmit'> & {
  readonly save: (close: () => Promise<void>) => Promise<void>;
  readonly failed: boolean;
}) {
  const { t } = useTranslation();
  const { close } = useRouteOverlay();
  return <FeedbackForm {...props} error={failed || undefined} errorContent={t('hostAgents.workspace.saveFailed')} onSubmit={() => save(close)} />;
}
