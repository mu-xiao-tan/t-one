import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { useParams } from 'react-router';
import { RouteDrawer } from '#components/route-drawer';
import { AgentPaging } from '../host-agents/history.js';
import { AgentStamp } from '../host-agents/status.js';
import { BoundServerSelect } from '../host-agents/workspace.js';
import { AccessFeedback, OverlayCancel, ReadFeedback } from '../inventory/feedback.js';
import { useInventoryAccess } from '../inventory/model.js';
import { checkPageSize, checkPath, pagedCheckPath, targetLabel, useCheckRead, type Check, type CheckList, type Observation, type WithData } from './model.js';
import { CheckBadge } from './status.js';

export default function AgentCheckDetail() {
  const { t } = useTranslation();
  const { checkId } = useParams();
  const view = useInventoryAccess('servers', 'view');
  const path = checkPath(checkId ?? '');
  const read = useCheckRead<WithData<Check>>(path, view.can && Boolean(checkId), true);
  const record = read.error ? undefined : read.data?.data;
  return (
    <RouteDrawer title={record?.label ?? t('agentChecks.details')} footer={<OverlayCancel />}>
      {!view.can ? <AccessFeedback access={view} /> : record ? <CheckDetails key={record.id} record={record} /> : (
        <ReadFeedback error={read.error} retry={read.reload} identity={path} />
      )}
    </RouteDrawer>
  );
}

function CheckDetails({ record }: { readonly record: Check }) {
  const { t } = useTranslation();
  const [chosen, setChosen] = useState<string>();
  const selected = record.recipients.find(({ id }) => id === chosen) ?? record.recipients[0];
  return <div className='space-y-5'>
    <section className='space-y-2'>
      <div className='flex flex-wrap items-center gap-2'><CheckBadge status={record.status} /><span className='text-sm'>{t(`agentChecks.kind.${record.target.kind}`)}</span></div>
      <p><code className='text-sm wrap-anywhere'>{targetLabel(record.target)}</code></p>
      {record.target.kind === 'http' ? <p className='text-sm text-muted-foreground'>{t('agentChecks.expectedStatus', { min: record.target.statusMin, max: record.target.statusMax })}</p> : null}
      <p className='text-sm text-muted-foreground'>{t('agentChecks.schedule', { interval: record.intervalSeconds, timeout: record.timeoutSeconds, revision: record.revision })}</p>
    </section>
    <section className='space-y-2'>
      <h3 className='text-sm font-semibold'>{t('agentChecks.agents')}</h3>
      <ul className='divide-y rounded-md border'>
        {record.recipients.map(({ id, name, status, latest }) => <li key={id} className='flex flex-wrap items-center justify-between gap-2 p-3 text-sm'>
          <span className='min-w-0 font-medium wrap-anywhere'>{name || id}</span>
          <div className='flex flex-wrap items-center gap-2'>
            <CheckBadge status={status} />
            {latest ? <span className='text-muted-foreground tabular-nums'>{t('agentChecks.latency', { count: latest.durationMs })}</span> : null}
          </div>
        </li>)}
      </ul>
    </section>
    {selected ? <section className='space-y-3'>
      <h3 className='text-sm font-semibold'>{t('agentChecks.history')}</h3>
      <BoundServerSelect servers={record.recipients} value={selected.id} onValueChange={setChosen} />
      <CheckHistory key={selected.id} checkId={record.id} serverId={selected.id} />
    </section> : null}
  </div>;
}

function CheckHistory({ checkId, serverId }: { readonly checkId: string; readonly serverId: string }) {
  const { t } = useTranslation();
  const [page, setPage] = useState(1);
  const path = pagedCheckPath(`${checkPath(checkId)}/agents/${encodeURIComponent(serverId)}/history`, page);
  const read = useCheckRead<CheckList<Observation>>(path, true, page === 1);
  if (read.error || !read.data) return <ReadFeedback error={read.error} retry={read.reload} identity={path} />;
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
