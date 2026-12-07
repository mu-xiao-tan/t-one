import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useSearchParams } from 'react-router';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { useListData } from '#hooks/use-list-data';
import type { DockerInventoryView } from '../../../server/routes/agent-docker-schemas.js';
import { useBoundServers } from '../host-agents/bound-servers.js';
import { useAgentRefresh, type WithData } from '../host-agents/model.js';
import { AgentStamp } from '../host-agents/status.js';
import { BoundServerSelect } from '../host-agents/workspace.js';
import { AccessFeedback, ReadFeedback } from '../inventory/feedback.js';
import { useInventoryAccess } from '../inventory/model.js';
import { DockerContainerCard } from './container.js';
import { DockerHistory } from './history.js';
import { DockerBatchConfirmDialog } from './mutations.js';
import { DockerProjectTrend } from './trend.js';

export default function AgentDockerPage() {
  const { t } = useTranslation();
  const view = useInventoryAccess('servers', 'view');
  const read = useBoundServers(view.can);
  const [params, setParams] = useSearchParams();
  const selected = read.servers?.find(({ id }) => id === params.get('server')) ?? read.servers?.[0];
  return (
    <PageContainer>
      <PageHeader title={t('agentDocker.title')} description={t('agentDocker.description')}
        actions={read.servers?.length && selected ? <BoundServerSelect servers={read.servers} value={selected.id} onValueChange={(id) => {
          setParams((previous) => { const next = new URLSearchParams(previous); next.set('server', id); return next; });
        }} /> : undefined} />
      <div className='mt-4 min-w-0'>
        {!view.can ? <AccessFeedback access={view} />
          : !read.servers ? <ReadFeedback error={read.error} retry={read.reload} />
            : selected ? <ServerDocker key={selected.id} serverId={selected.id} />
              : <p className='text-sm text-muted-foreground'>{t('agentDocker.noServers')}</p>}
      </div>
    </PageContainer>
  );
}

function ServerDocker({ serverId }: { readonly serverId: string }) {
  const { t } = useTranslation();
  const identity = useAuthorizationRevision();
  const path = `agentDocker/${encodeURIComponent(serverId)}`;
  const read = useListData<WithData<DockerInventoryView>>(path, { identity, keepPreviousData: true, scopes: [path] });
  useAgentRefresh(!read.error, read.reload, 30_000);
  const data = read.error ? undefined : read.data?.data;
  const candidates = data?.availability === 'available' && data.canUpdate && !data.stale
    ? data.containers.filter((row) => row.eligibility === 'eligible' && row.remoteDigest !== null) : [];
  return (
    <div className='space-y-6'>
      <section aria-label={t('agentDocker.inventory')} className='space-y-3'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h2 className='text-base font-semibold'>{t('agentDocker.inventory')}</h2>
          <div className='flex flex-wrap items-center gap-2'>
            {data?.canUpdate ? <DockerBatchConfirmDialog path={path} rows={candidates} /> : null}
            <Button type='button' size='sm' variant='outline' onClick={read.reload} disabled={read.loading}>{t('agentDocker.refresh')}</Button>
          </div>
        </div>
        {data ? <DockerInventory data={data} path={path} /> : <ReadFeedback identity={path} error={read.error} retry={read.reload} />}
      </section>
      {data ? <DockerProjectTrend path={path} rows={data.containers} historicalProjects={data.historicalProjects} /> : null}
      <DockerHistory path={`${path}/executions`} />
    </div>
  );
}

function DockerInventory({ data, path }: { readonly data: DockerInventoryView; readonly path: string }) {
  const { t } = useTranslation();
  return (
    <>
      <div className='flex flex-wrap items-center gap-2 text-sm text-muted-foreground'>
        <StatusBadge size='sm' tone={data.availability === 'available' && !data.stale ? 'success' : 'neutral'}>{t(`agentDocker.availability.${data.availability}`)}</StatusBadge>
        {data.observedAt ? <span>{t('agentDocker.observedAt')} <AgentStamp value={data.observedAt} /></span> : null}
      </div>
      {data.stale ? <p role='status' className='text-sm text-muted-foreground'>{t('agentDocker.stale')}</p> : null}
      {data.truncated ? <p className='text-sm text-muted-foreground'>{t('agentDocker.truncated')}</p> : null}
      {data.containers.length ? (
        <ul className='grid min-w-0 gap-3 xl:grid-cols-2'>
          {data.containers.map((row) => <DockerContainerCard key={row.target} row={row} path={path} canUpdate={data.canUpdate} stale={data.stale} />)}
        </ul>
      ) : data.availability === 'available' ? <p className='text-sm text-muted-foreground'>{t('agentDocker.empty')}</p> : null}
    </>
  );
}
