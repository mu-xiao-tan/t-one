import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { RecordLink } from '#components/record-link';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { Card, CardContent } from '#components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import {
  checkApi,
  checkPath,
  checkRoot,
  pagedCheckPath,
  useCheckRead,
  type Check,
  type CheckList,
} from '../agent-checks/model.js';
import { CheckBadge } from '../agent-checks/status.js';
import {
  CheckTrendAgentSelect,
  CheckTrendHistory,
  CheckTrendSelect,
} from '../agent-checks/trend.js';
import { useBoundServers } from '../host-agents/bound-servers.js';
import {
  monitoringMetricKeys,
  monitoringMetrics,
  useMonitoring,
  type MonitoringMetric,
} from '../host-agents/monitoring-model.js';
import { MonitoringTrend } from '../host-agents/monitoring-trend.js';
import { AgentStamp } from '../host-agents/status.js';
import { useTelemetryFormat } from '../host-agents/telemetry-format.js';
import { BoundServerSelect } from '../host-agents/workspace.js';
import { inventoryResource } from '../inventory/catalog.js';
import { ReadFeedback } from '../inventory/feedback.js';
import { useInventoryAccess } from '../inventory/model.js';

export function HomeMonitoring() {
  const { t } = useTranslation();
  const titleId = useId();
  const [tab, setTab] = useState('hosts');
  const view = useInventoryAccess('servers', 'view');
  const page = useCan({
    resource: { type: 'page', id: inventoryResource('servers') },
    action: 'access',
  });
  if (!view.can || !page.can) return null;
  return (
    <section aria-labelledby={titleId} className='min-w-0 space-y-3'>
      <div className='flex flex-wrap items-baseline justify-between gap-2'>
        <h2 id={titleId} className='text-lg font-semibold'>
          {t('home.monitoring.title')}
        </h2>
        <span className='text-sm text-muted-foreground'>
          {t('home.monitoring.range')}
        </span>
      </div>
      <Card>
        <CardContent className='min-w-0'>
          <Tabs value={tab} onValueChange={setTab}>
            <TabsList
              aria-labelledby={titleId}
              className='min-h-11 max-w-full sm:min-h-0'
            >
              <TabsTrigger value='hosts'>
                {t('home.monitoring.hosts')}
              </TabsTrigger>
              <TabsTrigger value='checks'>{t('agentChecks.title')}</TabsTrigger>
            </TabsList>
            <TabsContent value='hosts' keepMounted className='min-w-0 pt-2'>
              <HostPreview active={tab === 'hosts'} />
            </TabsContent>
            <TabsContent value='checks' keepMounted className='min-w-0 pt-2'>
              <CheckPreview active={tab === 'checks'} />
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </section>
  );
}

function HostPreview({ active }: { readonly active: boolean }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string>();
  const [metric, setMetric] = useState<MonitoringMetric>('cpu');
  const bound = useBoundServers(active);
  const server =
    bound.servers?.find(({ id }) => id === chosen) ?? bound.servers?.[0];
  const read = useMonitoring(
    server?.id ?? '',
    1,
    undefined,
    active && Boolean(server),
  );
  const format = useTelemetryFormat();
  if (!active) return null;
  if (!bound.servers)
    return (
      <ReadFeedback
        error={bound.error}
        retry={bound.reload}
        identity={bound.path}
      />
    );
  if (!server)
    return (
      <p className='text-sm text-muted-foreground'>
        {t('hostAgents.workspace.noBound')}
      </p>
    );
  const windows = (read.data?.os ?? server.os) === 'windows';
  const live = read.data?.live;
  const resources = live?.resources;
  const value =
    metric === 'cpu'
      ? resources?.cpuPercent
      : metric === 'memory'
        ? resources?.memoryPercent
        : resources?.rootDiskPercent;
  return (
    <div className='min-w-0 space-y-3'>
      <div className='grid min-w-0 gap-3 sm:grid-cols-2'>
        <BoundServerSelect
          servers={bound.servers}
          value={server.id}
          onValueChange={setChosen}
        />
        <CheckTrendSelect
          label={t('hostAgents.workspace.metric')}
          value={metric}
          items={monitoringMetricKeys.map((key) => ({
            value: key,
            label: t(
              windows && key === 'cpu'
                ? 'agentTelemetry.windowsCpu'
                : monitoringMetrics[key],
            ),
          }))}
          onChange={(key) => {
            if (key === 'cpu' || key === 'memory' || key === 'disk')
              setMetric(key);
          }}
        />
      </div>
      {read.error || !read.data ? (
        <ReadFeedback
          error={read.error}
          retry={read.reload}
          identity={read.path}
        />
      ) : (
        <>
          {live ? (
            <p className='flex flex-wrap items-baseline gap-x-2 gap-y-1 text-sm'>
              <span className='text-muted-foreground'>
                {t('home.monitoring.latestValue')}
              </span>
              <strong className='tabular-nums'>{format.percent(value)}</strong>
              <AgentStamp value={new Date(live.receivedAt).toISOString()} />
              {live.stale ? (
                <StatusBadge size='sm' tone='warning'>
                  {t('hostAgents.monitoring.stale')}
                </StatusBadge>
              ) : null}
            </p>
          ) : (
            <p className='text-sm text-muted-foreground'>
              {t('hostAgents.monitoring.noReport')}
            </p>
          )}
          <MonitoringTrend
            key={`${server.id}/${metric}`}
            historical={read.data.historical}
            windowStart={read.data.windowStart}
            windowEnd={read.data.windowEnd}
            metric={metric}
            windows={windows}
            compact
          />
        </>
      )}
      <RecordLink
        className='inline-flex min-h-11 items-center sm:min-h-8'
        to={`/agents/monitoring?${new URLSearchParams({ server: server.id })}`}
      >
        {t('agentTelemetry.openServer')}
      </RecordLink>
    </div>
  );
}

function CheckPreview({ active }: { readonly active: boolean }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<string>();
  const [agentChoice, setAgentChoice] = useState<{
    check: string;
    id: string;
  }>();
  const path = pagedCheckPath(checkApi, page);
  const read = useCheckRead<CheckList<Check>>(path, active, true);
  if (!active) return null;
  if (read.error || !read.data)
    return (
      <ReadFeedback error={read.error} retry={read.reload} identity={path} />
    );
  const { data: checks, meta } = read.data;
  const check = checks.find(({ id }) => id === chosen) ?? checks[0];
  const agent =
    check?.recipients.find(
      ({ id }) => agentChoice?.check === check.id && id === agentChoice.id,
    ) ?? check?.recipients[0];
  const agentPath =
    agent && check
      ? `${checkPath(check.id)}/agents/${encodeURIComponent(agent.id)}`
      : undefined;
  const lastPage = Math.max(1, Math.ceil(meta.total / meta.pageSize));
  return (
    <div className='min-w-0 space-y-3'>
      {check ? (
        <>
          <div className='grid min-w-0 gap-3 sm:grid-cols-2'>
            <CheckTrendSelect
              label={t('home.monitoring.pickCheck')}
              value={check.id}
              items={checks.map(({ id, label }) => ({ value: id, label }))}
              onChange={setChosen}
            />
            {agent ? (
              <CheckTrendAgentSelect
                agents={check.recipients}
                value={agent.id}
                onChange={(id) => setAgentChoice({ check: check.id, id })}
              />
            ) : null}
          </div>
          <div className='flex flex-wrap items-center gap-2 text-sm'>
            <CheckBadge status={agent?.status ?? check.status} />
            {agent?.latest ? (
              <span className='text-muted-foreground'>
                {t('home.monitoring.latestCheck')}:{' '}
                <AgentStamp value={agent.latest.receivedAt} />
              </span>
            ) : null}
          </div>
          <CheckTrendHistory key={agentPath} path={agentPath} compact />
          <RecordLink
            className='inline-flex min-h-11 items-center sm:min-h-8'
            to={{
              pathname: `${checkRoot}/${encodeURIComponent(check.id)}`,
              search: new URLSearchParams({
                page: String(page),
                ...(agent ? { agent: agent.id } : {}),
              }).toString(),
            }}
          >
            {t('home.monitoring.openCheck')}
          </RecordLink>
        </>
      ) : (
        <p className='text-sm text-muted-foreground'>
          {t('agentChecks.empty')}
        </p>
      )}
      {page > 1 || page < lastPage ? (
        <div className='flex flex-wrap items-center gap-2'>
          <Button
            variant='outline'
            disabled={page <= 1}
            onClick={() => setPage(page - 1)}
          >
            {t('dataTable.previousPage')}
          </Button>
          <span className='text-sm text-muted-foreground'>
            {t('dataTable.pageOf', { page, pageCount: lastPage })}
          </span>
          <Button
            variant='outline'
            disabled={page >= lastPage}
            onClick={() => setPage(page + 1)}
          >
            {t('dataTable.nextPage')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
