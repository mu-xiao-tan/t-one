import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { Button } from '#components/ui/button';
import { AgentPaging } from '../host-agents/history.js';
import { AgentStamp } from '../host-agents/status.js';
import { ReadFeedback } from '../inventory/feedback.js';
import { checkPageSize, pagedCheckPath, useCheckRead, type CheckBucket, type CheckList, type Observation } from './model.js';
import { CheckBadge } from './status.js';

export function CheckHistory({ path }: { readonly path: string }) {
  const { t } = useTranslation();
  const [view, setView] = useState<'history' | 'buckets'>('history');
  return <>
    <div className='flex flex-wrap gap-2'>
      <Button type='button' variant='outline' aria-pressed={view === 'history'} onClick={() => setView('history')}>{t('agentChecks.historyRecent')}</Button>
      <Button type='button' variant='outline' aria-pressed={view === 'buckets'} onClick={() => setView('buckets')}>{t('agentChecks.historyBuckets')}</Button>
    </div>
    {view === 'history' ? <RecentCheckResults path={`${path}/history`} /> : <CheckBuckets path={`${path}/buckets`} />}
  </>;
}

function RecentCheckResults({ path }: { readonly path: string }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const url = pagedCheckPath(path, page);
  const read = useCheckRead<CheckList<Observation>>(url, true, page === 1);
  if (read.error || !read.data) return <ReadFeedback error={read.error} retry={read.reload} identity={url} />;
  const { data: rows, meta } = read.data;
  return <>
    {rows.length ? <ul className='divide-y rounded-md border'>
      {rows.map((row) => <li className='space-y-1 p-3 text-sm' key={row.id}>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <CheckBadge status={row.status} /><span className='text-muted-foreground'><AgentStamp value={row.receivedAt} /></span>
        </div>
        <div className='flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground'>
          <span>{t(`agentChecks.outcome.${row.outcome}`)}</span>
          <span className='tabular-nums'>{t('agentChecks.latency', { count: row.durationMs })}</span>
          {row.httpStatus !== null ? <span>{t('agentChecks.httpStatus', { code: row.httpStatus })}</span> : null}
          <span>{t('agentChecks.revision', { revision: row.revision })}</span>
        </div>
      </li>)}
    </ul> : <p className='text-sm text-muted-foreground'>{t('agentChecks.noHistory')}</p>}
    {page > 1 || meta.total > checkPageSize ? <AgentPaging page={page} pageSize={checkPageSize} total={meta.total} busy={read.loading} onPage={setPage} /> : null}
  </>;
}

function CheckBuckets({ path }: { readonly path: string }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const url = pagedCheckPath(path, page);
  const read = useCheckRead<CheckList<CheckBucket>>(url, true, page === 1);
  if (read.error || !read.data) return <ReadFeedback error={read.error} retry={read.reload} identity={url} />;
  const { data: rows, meta } = read.data;
  return <>
    {rows.length ? <ul className='divide-y rounded-md border'>
      {rows.map(({ id, at, bucketSeconds, revision, success, failure, unknown, duration }) => <li className='space-y-1 p-3 text-sm tabular-nums' key={id}>
        <div className='flex flex-wrap justify-between gap-x-3 text-muted-foreground'>
          <AgentStamp value={at} />
          <span>{t('agentChecks.historyBucketSpan', { count: bucketSeconds })} · {t('agentChecks.revision', { revision })}</span>
        </div>
        <p>{t('agentChecks.historyCounts', { success, failure, unknown })}</p>
        <p className='text-muted-foreground'>{t('agentChecks.historyDuration', { ...duration, avg: Math.round(duration.avg * 10) / 10 })}</p>
      </li>)}
    </ul> : <p className='text-sm text-muted-foreground'>{t('agentChecks.noBuckets')}</p>}
    {page > 1 || meta.total > checkPageSize ? <AgentPaging page={page} pageSize={checkPageSize} total={meta.total} busy={read.loading} onPage={setPage} /> : null}
  </>;
}
