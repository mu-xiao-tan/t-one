import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import { Button } from '#components/ui/button';
import { useListData } from '#hooks/use-list-data';
import { inventoryResource, inventoryRoutes } from './catalog.js';
import { ReadFeedback } from './feedback.js';
import { inventoryPath, recordName, useInventoryAccess, type InventoryList } from './model.js';

type RelatedKind = 'deployments' | 'dockers';
const previewSize = 5;

// eslint-disable-next-line react-refresh/only-export-components -- the drawer and its related panel share these permissions.
export function useServerResourceAccess() {
  const deployments = useRelatedView('deployments');
  const dockers = useRelatedView('dockers');
  return { deployments, dockers };
}

export function ServerResources({ id, access: { deployments, dockers } }: {
  readonly id: string;
  readonly access: Readonly<Record<RelatedKind, boolean>>;
}) {
  const { t } = useTranslation();
  if (!deployments && !dockers) return null;
  return <section className='flex flex-col gap-4 border-t pt-4'>
    <h3 className='text-base font-medium'>{t('inventory.related')}</h3>
    {deployments ? <RelatedRecords kind='deployments' serverId={id} /> : null}
    {dockers ? <RelatedRecords kind='dockers' serverId={id} /> : null}
  </section>;
}

function useRelatedView(kind: RelatedKind) {
  const page = useCan({ resource: { type: 'page', id: inventoryResource(kind) }, action: 'access' });
  const view = useInventoryAccess(kind, 'view');
  return page.can && view.can;
}

function RelatedRecords({ kind, serverId }: { readonly kind: RelatedKind; readonly serverId: string }) {
  const { t } = useTranslation();
  const { search } = useLocation();
  const summaryField = kind === 'dockers' ? 'image' : 'description';
  const create = useInventoryAccess(kind, 'create');
  const path = inventoryPath(kind);
  const [page, setPage] = useState(1);
  const filter = new URLSearchParams({ serverId });
  const query = `${path}?${filter}&page=${page}&pageSize=${previewSize}`;
  const request = useListData<InventoryList>(query, { keepPreviousData: true, scopes: [path] });
  const result = request.error ? undefined : request.data;
  const pageCount = Math.max(1, Math.ceil((result?.meta.total ?? 0) / previewSize));
  return (
    <section aria-label={t(`inventory.${kind}.title`)} className='flex flex-col gap-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <h4 className='text-sm font-medium'>{t(`inventory.${kind}.title`)}</h4>
        {create.can ? <Button variant='outline' nativeButton={false} render={<Link to={{ pathname: `${kind}/new`, search }} />}>{t(`inventory.${kind}.new`)}</Button> : null}
      </div>
      {!result ? <ReadFeedback identity={`${path}:${serverId}`} error={request.error} retry={request.reload} /> : result.data.length ? (
        <ul className='divide-y rounded-md border text-sm'>
          {result.data.map((record) => <li key={record.id} className='flex flex-col gap-1 px-3 py-2 wrap-anywhere'>
            <span>{recordName(kind, record, t('inventory.unnamed'))}</span>
            {typeof record[summaryField] === 'string' && record[summaryField] ? <span className='line-clamp-2 text-muted-foreground'>{record[summaryField]}</span> : null}
          </li>)}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t(`inventory.${kind}.empty`)}</p>}
      {page > 1 || pageCount > 1 ? <div className='flex flex-wrap items-center gap-2'>
        <Button variant='outline' size='sm' disabled={page === 1 || request.loading} onClick={() => setPage(page - 1)}>{t('dataTable.previousPage')}</Button>
        {result && page <= pageCount ? <span className='text-sm text-muted-foreground' aria-live='polite'>{t('dataTable.pageOf', { page, pageCount })}</span> : null}
        <Button variant='outline' size='sm' disabled={page >= pageCount || request.loading} onClick={() => setPage(page + 1)}>{t('dataTable.nextPage')}</Button>
      </div> : null}
      {result?.meta.total ? <Button className='self-start' variant='ghost' nativeButton={false} render={<Link to={{ pathname: `/${inventoryRoutes[kind]}`, search: `?${filter}` }} />}>
        {t('inventory.serverResources.viewAll', { count: result.meta.total })}
      </Button> : null}
    </section>
  );
}
