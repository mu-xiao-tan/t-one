import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';
import { Link } from 'react-router';
import { Badge } from '#components/ui/badge';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '#components/ui/table';
import { useListData } from '#hooks/use-list-data';
import { SettingsModulePage } from '../settings-module-page.js';
import { SettingsError, SettingsLoading } from '../shared.js';
import { remindersApi, type HistoryItem, type Paged } from './model.js';

export default function ReminderHistory(): ReactElement {
  const { t, i18n } = useTranslation();
  const deliveryLog = useCan('unrestricted');
  const [page, setPage] = useState(1);
  const read = useListData<Paged<HistoryItem>>(`${remindersApi}/history?page=${page}`);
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
          <Button type='button' variant='outline' size='sm' onClick={read.reload} disabled={read.loading}>{t('inventoryReminders.reload')}</Button>
        </CardHeader>
        <CardContent>
          <SettingsError error={read.error} retry={read.reload} />
          {read.loading ? <SettingsLoading /> : null}
          {!read.loading && !read.error ? (
            <>
              {rows.length ? <HistoryRows rows={rows} dates={dates} /> : <p className='text-sm text-muted-foreground'>{t('inventoryReminders.history.empty')}</p>}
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
    </SettingsModulePage>
  );
}

const historyColumns = ['localDate', 'createdAt', 'inbox', 'email'] as const;

function HistoryRows({ rows, dates }: { rows: HistoryItem[]; dates: Intl.DateTimeFormat }): ReactElement {
  const { t } = useTranslation();
  const status = (value: HistoryItem['inboxStatus']) => <Badge variant='secondary'>{t(`inventoryReminders.status.${value}`)}</Badge>;
  const slot = ({ localDate, localTime }: HistoryItem) => localTime ? `${localDate} ${localTime}` : localDate;
  return (
    <>
      <div className='hidden sm:block'>
        <Table>
          <TableHeader><TableRow>{historyColumns.map((key) => <TableHead key={key}>{t(`inventoryReminders.history.${key}`)}</TableHead>)}</TableRow></TableHeader>
          <TableBody>{rows.map((row) => <TableRow key={row.id}>
            <TableCell>{slot(row)}</TableCell><TableCell>{dates.format(new Date(row.createdAt))}</TableCell>
            <TableCell>{status(row.inboxStatus)}</TableCell><TableCell>{status(row.emailStatus)}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </div>
      <ul className='divide-y sm:hidden'>
        {rows.map((row) => <li className='grid grid-cols-2 gap-2 py-3 text-sm' key={row.id}>
          <p className='font-medium'>{slot(row)}</p><p className='text-muted-foreground'>{dates.format(new Date(row.createdAt))}</p>
          <div><p className='text-muted-foreground'>{t('inventoryReminders.history.inbox')}</p>{status(row.inboxStatus)}</div>
          <div><p className='text-muted-foreground'>{t('inventoryReminders.history.email')}</p>{status(row.emailStatus)}</div>
        </li>)}
      </ul>
    </>
  );
}

export function ReminderPagination({ page, hasMore, change }: { page: number; hasMore: boolean; change: (page: number) => void }): ReactElement | null {
  const { t } = useTranslation();
  if (page === 1 && !hasMore) return null;
  return <div className='mt-4 flex items-center gap-2'>
    <Button type='button' variant='outline' size='sm' disabled={page === 1} onClick={() => change(page - 1)}>{t('inventoryReminders.previous')}</Button>
    <span className='text-sm tabular-nums text-muted-foreground'>{page}</span>
    <Button type='button' variant='outline' size='sm' disabled={!hasMore} onClick={() => change(page + 1)}>{t('inventoryReminders.next')}</Button>
  </div>;
}
