import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { useListData } from '#hooks/use-list-data';
import type { InventoryField } from '../../../shared/inventory.js';
import type { MaintenanceRecord, MaintenanceResult } from '../../../shared/server-maintenance.js';
import { ReadFeedback } from './feedback.js';
import { inventoryPath } from './model.js';
import { InventoryValue } from './values.js';

interface MaintenanceList {
  readonly data: readonly MaintenanceRecord[];
  readonly meta: { readonly total: number };
}

const pageSize = 10;
const performedDate: InventoryField = { key: 'performedAt', label: ['Date performed', '实际维护日期'], type: 'date' };
const resultTones: Record<MaintenanceResult, 'success' | 'warning' | 'neutral'> = {
  success: 'success', failure: 'warning', uncertain: 'neutral',
};

export function ServerMaintenance({ id, canViewMaintenance, canEdit }: {
  readonly id: string;
  readonly canViewMaintenance: boolean;
  readonly canEdit: boolean;
}) {
  if (!canViewMaintenance) return null;
  return <MaintenanceHistory key={id} path={`${inventoryPath('servers', id)}/maintenance`} canEdit={canEdit} />;
}

function MaintenanceHistory({ path, canEdit }: { readonly path: string; readonly canEdit: boolean }) {
  const { t } = useTranslation();
  const { search } = useLocation();
  const titleId = useId();
  const [page, setPage] = useState(1);
  const query = `${path}?page=${page}&pageSize=${pageSize}`;
  const request = useListData<MaintenanceList>(query, { keepPreviousData: true, scopes: [path] });
  const rows = request.data?.data ?? [];
  const pageCount = Math.max(1, Math.ceil((request.data?.meta.total ?? 0) / pageSize));
  const hasRows = rows.length > 0;
  return (
    <section aria-labelledby={titleId} className='flex flex-col gap-3 border-t pt-4'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h3 id={titleId} className='text-base font-medium'>{t('inventory.maintenance.title')}</h3>
        {canEdit ? <Button variant='outline' nativeButton={false} render={<Link to={{ pathname: 'maintenance', search }} />}>
          {t('inventory.maintenance.add')}
        </Button> : null}
      </div>
      <div aria-busy={request.loading}>
        {request.error || !request.data ? <ReadFeedback identity={query} error={request.error} retry={request.reload} /> : hasRows ? (
          <ul className='divide-y rounded-md border text-sm'>
            {rows.map((entry) => <MaintenanceEntry key={entry.id} entry={entry} />)}
          </ul>
        ) : <p className='text-sm text-muted-foreground'>{t(page === 1 ? 'inventory.maintenance.empty' : 'inventory.maintenance.emptyPage')}</p>}
      </div>
      {pageCount > 1 || page > 1 ? <div className='flex flex-wrap items-center justify-end gap-2'>
        <Button type='button' variant='outline' size='sm' disabled={request.loading || page <= 1} onClick={() => setPage(page - 1)}>
          {t('dataTable.previousPage')}
        </Button>
        {request.data && !request.loading && !request.error && page <= pageCount ? <span className='text-sm text-muted-foreground' aria-live='polite'>
          {t('dataTable.pageOf', { page, pageCount })}
        </span> : null}
        <Button type='button' variant='outline' size='sm' disabled={request.loading || Boolean(request.error) || page >= pageCount} onClick={() => setPage(page + 1)}>
          {t('dataTable.nextPage')}
        </Button>
      </div> : null}
    </section>
  );
}

function MaintenanceEntry({ entry }: { readonly entry: MaintenanceRecord }) {
  const { t } = useTranslation();
  const { result, registrar, registeredAt } = entry;
  return (
    <li className='flex flex-col gap-2 p-3'>
      <div className='flex flex-wrap items-start justify-between gap-2'>
        <p className='min-w-0 font-medium whitespace-pre-wrap wrap-anywhere'>{entry.summary}</p>
        <StatusBadge size='sm' tone={result ? resultTones[result] : 'neutral'}>
          {t(result ? `inventory.maintenance.results.${result}` : 'inventory.maintenance.resultNotRecorded')}
        </StatusBadge>
      </div>
      {entry.notes ? <p className='whitespace-pre-wrap wrap-anywhere'>{entry.notes}</p> : null}
      <dl className='flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground'>
        <div>
          <dt>{t('inventory.maintenance.performedAt')}</dt>
          <dd><time dateTime={entry.performedAt}><InventoryValue field={performedDate} value={entry.performedAt} /></time></dd>
        </div>
        <div>
          <dt>{t('inventory.maintenance.registrar')}</dt>
          <dd className='wrap-anywhere'>{registrar ? registrar.name ?? t('inventory.maintenance.registrarUnavailable') : t('inventory.maintenance.notRecorded')}</dd>
        </div>
        <div>
          <dt>{t('inventory.maintenance.registeredAt')}</dt>
          <dd>{registeredAt ? <time dateTime={registeredAt}><InventoryValue value={registeredAt} /></time> : t('inventory.maintenance.notRecorded')}</dd>
        </div>
      </dl>
    </li>
  );
}
