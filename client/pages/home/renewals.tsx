import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { ArrowUpRight, CalendarDays } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '#components/ui/button';
import { StatusBadge } from '#components/status-badge';
import { RecordLink } from '#components/record-link';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '#components/ui/table';
import { useListData } from '#hooks/use-list-data';
import type { InventoryList, ExpiryFilter } from '../inventory/model.js';

const expiryStates = ['expired', 'today', 'upcoming'] as const;
const limit = 6;
type RenewalKind = 'domains' | 'servers';

function useRenewalBucket(kind: RenewalKind, expiry: ExpiryFilter, active: boolean) {
  return useListData<InventoryList>(
    `inventory/${kind}?expiry=${expiry}&pageSize=${limit}&sort=expiresAt&order=asc`,
    { active },
  );
}

function useRenewalSource(kind: RenewalKind) {
  const id = `infraBook.${kind}`;
  const page = useCan({ resource: { type: 'page', id }, action: 'access' });
  const view = useCan({ resource: { type: 'composite', id }, action: 'view' });
  const active = page.can && view.can;
  const expired = useRenewalBucket(kind, 'expired', active);
  const today = useRenewalBucket(kind, 'today', active);
  const upcoming = useRenewalBucket(kind, 'upcoming', active);
  return { kind, active, expired, today, upcoming };
}

function bucketTotal(bucket: ReturnType<typeof useRenewalBucket>) {
  return bucket.loading || bucket.error ? undefined : bucket.data?.meta.total;
}

export function Renewals() {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const domains = useRenewalSource('domains');
  const servers = useRenewalSource('servers');
  const sources = [servers, domains].filter((source) => source.active);
  if (sources.length === 0) return null;
  const pending = sources.some((source) => expiryStates.some((status) => source[status].loading));
  const failures = sources.flatMap((source) => expiryStates.map((status) => source[status])).filter((request) => request.error);
  const tasks = sources.flatMap((source) => expiryStates.flatMap((status) => {
    const bucket = source[status];
    if (bucket.error) return [];
    return (bucket.data?.data ?? []).flatMap((record) => {
      const label = source.kind === 'domains' ? record.domain : record.name;
      const date = record.expiresAt;
      return typeof label === 'string' && typeof date === 'string'
        ? [{ kind: source.kind, id: record.id, label, date, status }]
        : [];
    });
  })).sort((first, second) => first.date.localeCompare(second.date) || first.id.localeCompare(second.id)).slice(0, limit);
  const format = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const formatCount = new Intl.NumberFormat(locale);

  return (
    <section aria-labelledby='renewal-overview' className='space-y-3'>
      <h2 id='renewal-overview' className='flex items-center gap-2 text-lg font-semibold tracking-tight'>
        <CalendarDays aria-hidden='true' className='size-4 text-primary' />{t('home.renewals.title')}
      </h2>
      <div className='overflow-hidden rounded-lg border bg-card text-card-foreground'>
        <Table aria-labelledby='renewal-overview' className='table-fixed'>
          <TableHeader className='bg-muted/50'>
            <TableRow>
              <TableHead scope='col' className='w-2/5 whitespace-normal'>{t('home.renewals.category')}</TableHead>
              {sources.map(({ kind }) => (
                <TableHead key={kind} scope='col' className='text-right whitespace-normal'>{t(`inventory.${kind}.title`)}</TableHead>
              ))}
              {sources.length > 1 ? <TableHead scope='col' className='text-right whitespace-normal'>{t('home.renewals.total')}</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {expiryStates.map((status) => {
              const label = t(`home.renewals.status.${status}`);
              const counts = sources.map((source) => bucketTotal(source[status]));
              const total = counts.reduce<number | undefined>((sum, count) => sum === undefined || count === undefined ? undefined : sum + count, 0);
              return (
                <TableRow key={status}>
                  <TableHead scope='row' className='h-auto py-2 whitespace-normal'>{label}</TableHead>
                  {sources.map(({ kind }, index) => {
                    const count = counts[index];
                    return (
                      <TableCell key={kind} className='p-1 text-right tabular-nums'>
                        {count ? (
                          <Link to={`/${kind}?expiry=${status}`} aria-label={`${t(`inventory.${kind}.title`)} · ${label}: ${formatCount.format(count)}`} className={`inline-flex min-h-8 items-center justify-end gap-1 rounded-md px-1.5 font-semibold hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${status === 'expired' ? 'text-destructive' : ''}`}>
                            {formatCount.format(count)}
                            <ArrowUpRight aria-hidden='true' className='hidden size-3 shrink-0 sm:block' />
                          </Link>
                        ) : <span className='px-1.5 text-muted-foreground'>{count === 0 ? '—' : '…'}</span>}
                      </TableCell>
                    );
                  })}
                  {sources.length > 1 ? (
                    <TableCell className='text-right font-semibold tabular-nums'>{total ? formatCount.format(total) : <span className='text-muted-foreground'>{total === 0 ? '—' : '…'}</span>}</TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {failures.length ? (
        <div role='alert' className='flex flex-wrap items-center gap-2 text-sm'>
          {t('home.renewals.failed')}
          <Button size='sm' variant='outline' onClick={() => failures.forEach((item) => item.reload())}>{t('status.retry')}</Button>
        </div>
      ) : null}
      <section aria-labelledby='renewal-queue' className='overflow-hidden rounded-lg border bg-card text-card-foreground'>
        <h3 id='renewal-queue' className='border-b px-4 py-3 text-sm font-medium'>{t('home.renewals.records')}</h3>
        {tasks.length ? (
          <ol className='divide-y'>
            {tasks.map(({ kind, id, label, date, status }) => (
              <li key={`${kind}:${id}`} className='grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 text-sm'>
                <div className='min-w-0'>
                  <RecordLink to={`/renewals/${kind}/${encodeURIComponent(id)}`} className='wrap-anywhere'>{label}</RecordLink>
                  <p className='text-xs text-muted-foreground'>{t(`inventory.${kind}.title`)}</p>
                </div>
                <div className='flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3'>
                  <StatusBadge size='sm' tone={status === 'expired' ? 'warning' : status === 'today' ? 'info' : 'neutral'}>{t(`home.renewals.status.${status}`)}</StatusBadge>
                  <time dateTime={date} className='text-xs tabular-nums text-muted-foreground'>{format.format(new Date(date))}</time>
                </div>
              </li>
            ))}
          </ol>
        ) : pending ? <p className='px-4 py-3 text-sm text-muted-foreground' role='status'>{t('status.loading')}</p> : !failures.length ? <p className='px-4 py-3 text-sm text-muted-foreground'>{t('home.renewals.empty')}</p> : null}
      </section>
    </section>
  );
}
