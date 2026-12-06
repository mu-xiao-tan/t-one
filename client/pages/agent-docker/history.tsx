import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { useListData } from '#hooks/use-list-data';
import type { DockerExecutionView, DockerJobView } from '../../../server/routes/agent-docker-schemas.js';
import { AgentPaging } from '../host-agents/history.js';
import { useAgentRefresh, type WithData } from '../host-agents/model.js';
import { AgentStamp } from '../host-agents/status.js';
import { ReadFeedback } from '../inventory/feedback.js';

type JobList = { readonly data: readonly DockerJobView[]; readonly meta: { readonly total: number } };
const pageSize = 20;

export function DockerWorkflowExecutions() {
  return <DockerHistory path='agentDockerWorkflows/executions' showServer />;
}

export function DockerHistory({ path, showServer = false }: { readonly path: string; readonly showServer?: boolean }) {
  const { t } = useTranslation();
  const headingId = useId();
  const identity = useAuthorizationRevision();
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<string>();
  const read = useListData<JobList>(`${path}?page=${page}&pageSize=${pageSize}`, { identity, scopes: [path] });
  useAgentRefresh(page === 1 && !read.error, read.reload, 15_000);
  const rows = read.error ? undefined : read.data?.data;
  const total = read.data?.meta.total ?? 0;
  return (
    <section aria-labelledby={headingId} className='space-y-3 border-t pt-4'>
      <h2 id={headingId} className='text-base font-semibold'>{t('agentDocker.history.title')}</h2>
      {!rows ? <ReadFeedback error={read.error} retry={read.reload} /> : rows.length ? (
        <ul className='divide-y rounded-md border'>
          {rows.map((row) => <JobRow key={row.id} row={row} path={path} showServer={showServer} selected={row.id === selected}
            onSelect={() => setSelected(row.id === selected ? undefined : row.id)} />)}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t('agentDocker.history.empty')}</p>}
      {rows && (page > 1 || total > pageSize) ? <AgentPaging page={page} pageSize={pageSize} total={total} busy={read.loading} onPage={setPage} /> : null}
    </section>
  );
}

function JobRow({ row, selected, onSelect, path, showServer }: {
  readonly row: DockerJobView; readonly selected: boolean; readonly onSelect: () => void; readonly path: string; readonly showServer: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const { unconfirmed } = row;
  return (
    <li className='min-w-0 space-y-2 p-3 text-sm'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex min-w-0 flex-wrap items-center gap-2'>
          <span className='font-medium wrap-anywhere'>{row.name}</span>
          <StatusBadge size='sm' tone={row.status === 'succeeded' ? 'success' : row.reason || unconfirmed ? 'warning' : 'info'}>
            {t(`agentDocker.job.${unconfirmed ? 'unconfirmed' : row.status}`)}
          </StatusBadge>
          <span className='text-muted-foreground'>{t(`agentDocker.mode.${row.mode}`)}</span>
        </div>
        <Button type='button' size='sm' variant='ghost' aria-expanded={selected} aria-controls={selected ? id : undefined} onClick={onSelect}>
          {t('agentDocker.history.details')}
        </Button>
      </div>
      <div className='flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground'>
        {showServer ? <span className='wrap-anywhere'>{row.serverId}</span> : null}
        <span className='font-mono text-xs wrap-anywhere'>{row.digest}</span>
        <AgentStamp value={row.statusChangedAt} />
      </div>
      {row.reason ? <p className='text-muted-foreground'>{t(`agentDocker.reason.${row.reason}`)}</p> : null}
      {selected ? <JobHistory path={`${path}/${row.id}`} id={id} /> : null}
    </li>
  );
}

function JobHistory({ path, id }: { readonly path: string; readonly id: string }) {
  const { t } = useTranslation();
  const identity = useAuthorizationRevision();
  const read = useListData<WithData<DockerExecutionView>>(path, { identity });
  useAgentRefresh(Boolean(read.data?.data.status === 'waiting' || read.data?.data.status === 'updating'), read.reload, 15_000);
  const data = read.error ? undefined : read.data?.data;
  return (
    <div id={id}>
      {data ? <ol className='space-y-2 border-t pt-3'>
        {data.history.map((step) => (
          <li key={step.transition} className='flex flex-wrap gap-x-3 gap-y-1'>
            <span>{t(`agentDocker.job.${step.to}`)}</span>
            <span className='wrap-anywhere text-muted-foreground'>{step.actorId}</span>
            <AgentStamp value={step.at} />
          </li>
        ))}
      </ol> : <ReadFeedback error={read.error} retry={read.reload} />}
    </div>
  );
}
