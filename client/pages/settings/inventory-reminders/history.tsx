import { useAuthorizationRevision, useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '#components/ui/table';
import { useListData } from '#hooks/use-list-data';
import { SettingsModulePage } from '../settings-module-page.js';
import { SettingsError, SettingsLoading } from '../shared.js';
import { ReminderHistoryFilters } from './history-filters.js';
import { ReminderHistoryDetail } from './history-detail.js';
import { remindersApi, type DispatchStatus, type HistoryFilters, type HistoryItem, type Paged } from './model.js';
import { ReminderPagination } from './pagination.js';
import { reminderSettingsResource } from './routes.js';
import { ReminderScan } from './scan.js';

export default function ReminderHistory(): ReactElement {
  const identity = useAuthorizationRevision();
  return <History key={identity} identity={identity} />;
}

function History({ identity }: { identity: unknown }): ReactElement {
  const { t, i18n } = useTranslation();
  const deliveryLog = useCan('unrestricted');
  const configure = useCan({ resource: reminderSettingsResource, action: 'configure' });
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<HistoryFilters>({});
  const [selected, setSelected] = useState<string>();
  const params = new URLSearchParams({ page: String(page) });
  if (filters.kind) params.set('kind', filters.kind);
  if (filters.resource) params.set('resourceId', filters.resource.id);
  if (filters.status) params.set('status', filters.status);
  const read = useListData<Paged<HistoryItem>>(`${remindersApi}/history?${params}`, { identity });
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  const rows = read.data?.data ?? [];
  return (
    <SettingsModulePage description={t('inventoryReminders.description')}>
      <Card>
        <CardHeader className='flex flex-wrap items-start justify-between gap-3 border-b bg-muted/30 pb-4'>
          <div className='min-w-0 space-y-1'>
            <CardTitle className='text-base font-semibold'>{t('inventoryReminders.history.title')}</CardTitle>
            <CardDescription>{t('inventoryReminders.history.description')}</CardDescription>
          </div>
          <div className='flex flex-wrap items-start gap-2'>
            {configure.can ? <ReminderScan onScanned={read.reload} /> : null}
            <Button type='button' variant='outline' size='sm' onClick={read.reload} disabled={read.loading}>{t('inventoryReminders.reload')}</Button>
          </div>
        </CardHeader>
        <CardContent>
          <ReminderHistoryFilters filters={filters} identity={identity} change={(next) => { setFilters(next); setPage(1); }} />
          <SettingsError error={read.error} retry={read.reload} />
          {read.loading ? <SettingsLoading /> : null}
          {!read.loading && !read.error ? (
            <>
              {rows.length ? <HistoryRows rows={rows} dates={dates} select={setSelected} /> : <p className='text-sm text-muted-foreground'>
                {t(filters.kind || filters.status ? 'inventoryReminders.history.noMatches' : 'inventoryReminders.history.empty')}
              </p>}
              <ReminderPagination page={page} hasMore={read.data?.meta.hasMore ?? false} change={setPage} />
            </>
          ) : null}
          {deliveryLog.can ? (
            <details className='mt-5 border-t pt-4 text-sm'>
              <summary className='w-fit cursor-pointer font-medium'>{t('inventoryReminders.history.diagnostics')}</summary>
              <p className='mt-2 text-muted-foreground'>{t('inventoryReminders.history.diagnosticsHint')}</p>
              <Link className='mt-2 inline-block underline underline-offset-4' to='/settings/notifications?tab=deliveries'>
                {t('inventoryReminders.history.openDeliveryLog')}
              </Link>
            </details>
          ) : null}
        </CardContent>
      </Card>
      {selected ? <ReminderHistoryDetail key={selected} id={selected} identity={identity} root={deliveryLog.can} close={() => setSelected(undefined)} refreshList={read.reload} /> : null}
    </SettingsModulePage>
  );
}

const historyColumns = ['localDate', 'createdAt', 'inbox', 'email'] as const;

function HistoryRows({ rows, dates, select }: { rows: HistoryItem[]; dates: Intl.DateTimeFormat; select: (id: string) => void }): ReactElement {
  const { t } = useTranslation();
  const status = (value: DispatchStatus | null) => value
    ? <StatusBadge size='sm' tone={value === 'accepted' ? 'success' : value === 'failed' || value === 'unknown' ? 'warning' : 'neutral'}>{t(`inventoryReminders.status.${value}`)}</StatusBadge>
    : <span className='text-muted-foreground'>{t('inventoryReminders.history.unavailable')}</span>;
  const slot = ({ localDate, localTime }: HistoryItem) => localTime ? `${localDate} ${localTime}` : localDate;
  const actions = (row: HistoryItem) => <RowActions label={t('inventoryReminders.history.rowActions', { slot: slot(row) })}
    actions={[{ key: 'detail', label: t('inventoryReminders.history.open'), onClick: () => select(row.id) }]} />;
  return (
    <>
      <div className='hidden sm:block'>
        <Table>
          <TableHeader><TableRow>{historyColumns.map((key) => <TableHead key={key}>{t(`inventoryReminders.history.${key}`)}</TableHead>)}<TableHead><span className='sr-only'>{t('inventoryReminders.history.open')}</span></TableHead></TableRow></TableHeader>
          <TableBody>{rows.map((row) => <TableRow key={row.id}>
            <TableCell>{slot(row)}</TableCell><TableCell>{dates.format(new Date(row.createdAt))}</TableCell>
            <TableCell>{status(row.inboxStatus)}</TableCell><TableCell>{status(row.emailStatus)}</TableCell>
            <TableCell>{actions(row)}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      <ul className='divide-y sm:hidden'>
        {rows.map((row) => <li className='grid grid-cols-2 gap-2 py-3 text-sm' key={row.id}>
          <div className='col-span-2 flex items-start justify-between gap-2'>
            <div><p className='font-medium'>{slot(row)}</p><p className='text-muted-foreground'>{dates.format(new Date(row.createdAt))}</p></div>
            {actions(row)}
          </div>
          <div><p className='text-muted-foreground'>{t('inventoryReminders.history.inbox')}</p>{status(row.inboxStatus)}</div>
          <div><p className='text-muted-foreground'>{t('inventoryReminders.history.email')}</p>{status(row.emailStatus)}</div>
        </li>)}
      </ul>
    </>
  );
}
