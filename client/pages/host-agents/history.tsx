import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { Loading } from '#components/loading';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { useListData } from '#hooks/use-list-data';
import { SettingsError } from '../settings/shared.js';
import { useAgentRefresh, type AgentHistory, type AgentHistoryEntry } from './model.js';
import { AgentStamp } from './status.js';

const pageSize = 20;

export function AgentHistoryList({ path, scope, workflow = false }: { readonly path: string; readonly scope: string; readonly workflow?: boolean }) {
  const { t } = useTranslation();
  const heading = useId();
  const identity = useAuthorizationRevision();
  const [page, setPage] = useState(1);
  const read = useListData<AgentHistory<AgentHistoryEntry & { serverId?: string }>>(`${path}?${new URLSearchParams({ page: String(page), pageSize: String(pageSize) })}`, { identity, scopes: [scope] });
  useAgentRefresh(page === 1, read.reload, 30_000);
  const rows = read.error ? undefined : read.data?.data;
  const total = read.data?.meta.total ?? 0;
  return (
    <section aria-labelledby={heading} className='space-y-3 border-t pt-4'>
      <h4 id={heading} className='text-sm font-semibold'>{t(workflow ? 'settings.workflows.executions' : 'hostAgents.history.title')}</h4>
      {read.error ? <SettingsError error={read.error} retry={read.reload} /> : !rows ? <Loading className='min-h-16' /> : rows.length ? (
        <ul className='divide-y rounded-md border'>
          {rows.map((row) => <HistoryRow key={row.id} row={row} />)}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t(workflow ? 'settings.workflows.emptyExecutions' : 'hostAgents.history.empty')}</p>}
      {rows && (page > 1 || total > pageSize) ? <AgentPaging page={page} pageSize={pageSize} total={total} busy={read.loading} onPage={setPage} /> : null}
    </section>
  );
}

function HistoryRow({ row }: { readonly row: AgentHistoryEntry & { serverId?: string } }) {
  const { t } = useTranslation();
  return (
    <li className='space-y-2 p-3 text-sm'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <StatusBadge size='sm'>{t(`hostAgents.history.kind.${row.kind}`)}</StatusBadge>
          <span className='font-medium'>{t(`hostAgents.history.action.${row.action}`)}</span>
        </div>
        <span className='text-muted-foreground'><AgentStamp value={row.at} /></span>
      </div>
      {(row.serverId || row.version || row.revision !== null || row.actorId || row.recordId || row.waveId || row.to) ? (
        <dl className='flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground'>
          {row.serverId ? <HistoryDatum label={t('hostAgents.history.server')}><Link className='underline underline-offset-4' to={`/servers/${encodeURIComponent(row.serverId)}`}>{row.serverId}</Link></HistoryDatum> : null}
          {row.version ? <HistoryDatum label={t('hostAgents.version')}>{row.version}</HistoryDatum> : null}
          {row.revision !== null ? <HistoryDatum label={t('hostAgents.config.revision')}>{row.revision}</HistoryDatum> : null}
          {row.revision !== null ? <HistoryDatum label={t('hostAgents.config.override')}>{row.intervalSeconds === null ? t('hostAgents.config.local') : t('hostAgents.config.seconds', { count: row.intervalSeconds })}</HistoryDatum> : null}
          {row.actorId ? <HistoryDatum label={t('hostAgents.history.actor')}>{row.actorId}</HistoryDatum> : null}
          {row.recordId ? <HistoryDatum label={t('hostAgents.history.operation')}>{row.recordId}</HistoryDatum> : null}
          {row.waveId ? <HistoryDatum label={t('hostAgents.wave.id')}>{row.waveId}</HistoryDatum> : null}
          {row.to ? <HistoryDatum label={t('hostAgents.history.transition')}>{row.from ? t('hostAgents.history.transitionValue', { from: t(`hostAgents.workflow.state.${row.from}`), to: t(`hostAgents.workflow.state.${row.to}`) }) : t(`hostAgents.workflow.state.${row.to}`)}</HistoryDatum> : null}
        </dl>
      ) : null}
    </li>
  );
}

function HistoryDatum({ label, children }: { readonly label: string; readonly children: React.ReactNode }) {
  return <div className='flex min-w-0 flex-wrap gap-x-1'><dt className='font-medium'>{label}:</dt><dd className='wrap-anywhere'>{children}</dd></div>;
}

export function AgentPaging({ page, pageSize, total, busy, onPage }: {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly busy: boolean;
  readonly onPage: (page: number) => void;
}) {
  const { t } = useTranslation();
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return (
    <div className='flex flex-wrap items-center gap-2'>
      <Button type='button' size='sm' variant='outline' disabled={busy || page <= 1} onClick={() => onPage(page - 1)}>{t('inventoryReminders.previous')}</Button>
      <span className='text-sm tabular-nums text-muted-foreground'>{t('hostAgents.page', { page, total: pages })}</span>
      <Button type='button' size='sm' variant='outline' disabled={busy || page >= pages} onClick={() => onPage(page + 1)}>{t('inventoryReminders.next')}</Button>
    </div>
  );
}
