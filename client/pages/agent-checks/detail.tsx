import { useTranslation } from '@nocobase/i18n/client';
import { useParams, useSearchParams } from 'react-router';
import { RouteDrawer } from '#components/route-drawer';
import { AccessFeedback, OverlayCancel, ReadFeedback } from '../inventory/feedback.js';
import { useInventoryAccess } from '../inventory/model.js';
import { CheckHistory } from './history.js';
import { checkPath, targetLabel, useCheckRead, type Check, type WithData } from './model.js';
import { CheckRecipientActions } from './recipient-actions.js';
import { CheckBadge } from './status.js';
import { CheckTrendAgentSelect, CheckTrendHistory } from './trend.js';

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
  const [search, setSearch] = useSearchParams();
  const selected = record.recipients.find(({ id }) => id === search.get('agent')) ?? record.recipients[0];
  const historyPath = selected ? `${checkPath(record.id)}/agents/${encodeURIComponent(selected.id)}` : undefined;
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
    {selected && historyPath ? <section className='space-y-3'>
      <h3 className='text-sm font-semibold'>{t('agentChecks.history')}</h3>
      <CheckTrendAgentSelect agents={record.recipients} value={selected.id} onChange={(id) => setSearch((previous) => {
        const next = new URLSearchParams(previous);
        next.set('agent', id);
        return next;
      }, { replace: true })} />
      <CheckTrendHistory path={historyPath} />
      <CheckRecipientActions key={`actions/${selected.id}`} path={historyPath} recipient={selected} revision={record.revision} />
      <CheckHistory key={selected.id} path={historyPath} />
    </section> : null}
  </div>;
}
