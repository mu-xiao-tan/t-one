import { ApiClientError } from '@nocobase/app-client';
import { useAuthorizationRevision, useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, type ReactNode } from 'react';
import { Link } from 'react-router';
import { Loading } from '#components/loading';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import { useListData } from '#hooks/use-list-data';
import { ReadFeedback } from '../inventory/feedback.js';
import { AgentBinding } from './binding.js';
import { ConfigurationForm, UpdateForm } from './management.js';
import { AgentHistoryList } from './history.js';
import { AgentMonitoring } from './monitoring.js';
import { AgentMonitoringPolicy } from './monitoring-policy.js';
import { hostAgentPath, hostAgentResourceId, hostAgentSettingsPath, runningBinding, useAgentRefresh, type AgentConfiguration, type HostAgent, type WithData } from './model.js';
import { AgentStamp, AgentStateBadge, AgentUpdateBadge } from './status.js';

type Workspace = 'monitoring' | 'operations';

export function AgentPanel({ serverId, management = false, workspace, section, active = true }: {
  readonly serverId: string;
  readonly management?: boolean;
  readonly workspace?: Workspace;
  readonly section?: 'connection';
  readonly active?: boolean;
}) {
  const identity = useAuthorizationRevision();
  return <AgentPanelContent key={`${identity}:${serverId}`} serverId={serverId} management={management} workspace={workspace} section={section} active={active} />;
}

function AgentPanelContent({ serverId, management, workspace, section, active: visible }: {
  readonly serverId: string;
  readonly management: boolean;
  readonly workspace?: Workspace;
  readonly section?: 'connection';
  readonly active: boolean;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const settings = useCan({ resource: { type: 'settings', id: hostAgentResourceId }, action: 'read' }, { enabled: visible && !management && workspace !== 'monitoring' });
  const path = hostAgentPath(serverId);
  const read = useListData<WithData<HostAgent>>(path, { active: visible, scopes: [path] });
  const accessDenied = read.error instanceof ApiClientError && [401, 403, 404].includes(read.error.status);
  useAgentRefresh(visible && !accessDenied, read.reload, 15_000);
  const agent = accessDenied ? undefined : read.data?.data;
  const monitoring = agent?.monitoringSupported && runningBinding(agent);
  const active = agent && runningBinding(agent);
  const detail = !management && !workspace;
  const showConnection = detail;
  const showMonitoring = workspace === 'monitoring' || (detail && section !== 'connection');
  const showHeading = agent && !workspace;
  const canManage = agent && settings.can && (agent.capabilities.configure || agent.capabilities.update || agent.capabilities.history);
  if (workspace && !read.error && agent && !active) return <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.noBound')}</p>;
  return (
    <section aria-labelledby={showHeading ? headingId : undefined} className={management || workspace || section ? 'space-y-4' : 'space-y-4 border-t pt-4'}>
      {showHeading ? <h3 id={headingId} className='text-base font-medium'>{t('hostAgents.title')}</h3> : null}
      {read.error ? <ReadFeedback identity={path} error={read.error} retry={read.reload} /> : visible && !agent ? <Loading className='min-h-16' identity={path} /> : null}
      {agent ? <div className='space-y-4' inert={Boolean(read.error)}>
        {!management && (workspace !== 'monitoring' || !monitoring) ? <AgentSnapshot agent={agent} /> : null}
        {showConnection && agent.capabilities.bind ? <AgentBinding agent={agent} /> : null}
        {(showConnection || workspace === 'operations') && canManage ? (
          <Button type='button' nativeButton={false} variant='outline' render={<Link to={`${hostAgentSettingsPath}?${new URLSearchParams({ server: serverId })}`} />}>
            {t('hostAgents.openSettings')}
          </Button>
        ) : null}
        {active && showMonitoring ? (
          monitoring ? (
            <AgentMonitoring serverId={serverId} connection={agent.state}
              heartbeatSnapshot={agent.resourceSnapshot ? <ResourceSnapshot snapshot={agent.resourceSnapshot} /> : null} />
          ) : agent.os === 'linux' ? <ResourceSnapshot snapshot={agent.resourceSnapshot} />
            : workspace ? <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.noMonitoring')}</p> : null
        ) : null}
        {workspace === 'operations' && !canManage && !agent.capabilities.history && !settings.isPending ? (
          <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.noOperations')}</p>
        ) : null}
        {management ? <Tabs defaultValue='settings'>
          <TabsList className='h-auto max-w-full flex-wrap justify-start'>
            <TabsTrigger value='settings'>{t('hostAgents.management.settings')}</TabsTrigger>
            {agent.capabilities.history ? <TabsTrigger value='history'>{t('hostAgents.management.history')}</TabsTrigger> : null}
          </TabsList>
          <TabsContent value='settings' keepMounted className='space-y-4'>
            <AgentSnapshot agent={agent} />
            {active && agent.capabilities.configure ? <ConfigurationForm agent={agent} /> : null}
            {active && agent.capabilities.update ? <UpdateForm agent={agent} /> : null}
            {monitoring && agent.capabilities.configure ? <AgentMonitoringPolicy serverId={serverId} connection={agent.state} /> : null}
          </TabsContent>
          {agent.capabilities.history ? <TabsContent value='history'><AgentHistoryList path={`${path}/history`} scope={`${path}/history`} /></TabsContent> : null}
        </Tabs> : null}
        {workspace === 'operations' && agent.capabilities.history ? <AgentHistoryList path={`${path}/history`} scope={`${path}/history`} /> : null}
      </div> : null}
    </section>
  );
}

function AgentSnapshot({ agent }: { readonly agent: HostAgent }) {
  const { t } = useTranslation();
  const { config, update } = agent;
  const empty = t('inventory.emptyValue');
  const platform = [agent.os, agent.arch, agent.build].filter(Boolean).join(' / ');
  return (
    <>
      <dl className='grid gap-3 text-sm sm:grid-cols-2'>
        <AgentDatum label={t('hostAgents.state')}><AgentStateBadge state={agent.state} /></AgentDatum>
        <AgentDatum label={t('hostAgents.version')}>{agent.version ?? empty}</AgentDatum>
        <AgentDatum label={t('hostAgents.lastSeen')}><AgentStamp value={agent.lastSeen} /></AgentDatum>
        {agent.inventoryProfileReportedAt ? <AgentDatum label={t('hostAgents.inventoryReportedAt')}><AgentStamp value={agent.inventoryProfileReportedAt} /></AgentDatum> : null}
        {platform ? <AgentDatum label={t('hostAgents.platform')}>{platform}</AgentDatum> : null}
        {agent.inviteExpiresAt ? <AgentDatum label={t('hostAgents.binding.inviteExpires')}><AgentStamp value={agent.inviteExpiresAt} /></AgentDatum> : null}
      </dl>
      {agent.state === 'offline' ? <p className='text-sm text-muted-foreground'>{t('hostAgents.offlineHint')}</p> : null}
      {runningBinding(agent) ? <ConfigurationSnapshot config={config} /> : null}
      {update ? (
        <dl className='grid gap-3 text-sm sm:grid-cols-2'>
          <AgentDatum label={t('hostAgents.update.lastTarget')}>{update.version}</AgentDatum>
          <AgentDatum label={t('hostAgents.update.result')}><AgentUpdateBadge status={update.status} /></AgentDatum>
          <AgentDatum label={t('hostAgents.update.changedAt')}><AgentStamp value={update.updatedAt} /></AgentDatum>
          {update.waveId ? <AgentDatum label={t('hostAgents.wave.id')}>{update.waveId}</AgentDatum> : null}
          {!update.enabled && update.status !== 'paused' ? <AgentDatum label={t('hostAgents.update.policy')}>{t('hostAgents.update.status.paused')}</AgentDatum> : null}
        </dl>
      ) : null}
    </>
  );
}

function ResourceSnapshot({ snapshot }: { readonly snapshot: HostAgent['resourceSnapshot'] }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const headingId = useId();
  let details: ReactNode;
  if (snapshot) {
    const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 2 });
    const empty = t('inventory.emptyValue');
    const format = (value: number | null) => value === null ? empty : percent.format(value / 100);
    details = (
      <dl className='grid gap-3 text-sm sm:grid-cols-2'>
        <AgentDatum label={t('hostAgents.resources.cpu')}>{format(snapshot.cpuPercent)}</AgentDatum>
        <AgentDatum label={t('hostAgents.resources.memory')}>{format(snapshot.memoryPercent)}</AgentDatum>
        <AgentDatum label={t('hostAgents.resources.rootDisk')}>{format(snapshot.rootDiskPercent)}</AgentDatum>
        <AgentDatum label={t('hostAgents.resources.reportedAt')}><AgentStamp value={snapshot.reportedAt} /></AgentDatum>
      </dl>
    );
  } else {
    details = <p className='text-sm text-muted-foreground'>{t('hostAgents.resources.noSample')}</p>;
  }

  return (
    <section aria-labelledby={headingId} className='space-y-3'>
      <div className='flex flex-wrap items-center gap-2'>
        <h4 id={headingId} className='text-sm font-medium'>{t('hostAgents.resources.title')}</h4>
        {snapshot?.stale ? <StatusBadge tone='warning' size='sm'>{t('hostAgents.resources.stale')}</StatusBadge> : null}
      </div>
      {details}
    </section>
  );
}

function ConfigurationSnapshot({ config }: { readonly config: AgentConfiguration }) {
  const { t } = useTranslation();
  const { intervalSeconds, defaultIntervalSeconds, revision, appliedRevision, effectiveIntervalSeconds } = config;
  const expected = intervalSeconds ?? defaultIntervalSeconds;
  const source = intervalSeconds !== null ? 'server' : defaultIntervalSeconds != null ? 'global' : 'local';
  return (
    <dl className='grid gap-3 text-sm sm:grid-cols-2'>
      <AgentDatum label={t('hostAgents.config.source')}>{t(`hostAgents.config.${source}`)}</AgentDatum>
      {expected != null ? <AgentDatum label={t('hostAgents.config.override')}>{t('hostAgents.config.seconds', { count: expected })}</AgentDatum> : null}
      <AgentDatum label={t('hostAgents.config.effective')}>{effectiveIntervalSeconds === null ? t('inventory.emptyValue') : t('hostAgents.config.seconds', { count: effectiveIntervalSeconds })}</AgentDatum>
      <AgentDatum label={t('hostAgents.config.revision')}>{revision}</AgentDatum>
      <AgentDatum label={t('hostAgents.config.appliedRevision')}>{appliedRevision ?? t('inventory.emptyValue')}</AgentDatum>
      {appliedRevision !== revision ? <div className='text-muted-foreground sm:col-span-2'><dt className='sr-only'>{t('hostAgents.config.appliedRevision')}</dt><dd>{t('hostAgents.config.awaiting')}</dd></div> : null}
    </dl>
  );
}

function AgentDatum({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <div className='min-w-0'><dt className='text-muted-foreground'>{label}</dt><dd className='mt-1 wrap-anywhere'>{children}</dd></div>;
}
