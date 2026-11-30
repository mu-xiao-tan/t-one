import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { ArrowUpRight, CalendarDays, Globe, Server } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '#components/ui/button';
import { StatusBadge } from '#components/status-badge';
import { RecordLink } from '#components/record-link';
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

export function Renewals() {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const domains = useRenewalSource('domains');
  const servers = useRenewalSource('servers');
  const sources = [domains, servers].filter((source) => source.active);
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

  return (
    <section aria-labelledby='renewal-overview' className='space-y-3'>
      <h2 id='renewal-overview' className='flex items-center gap-2 text-lg font-semibold tracking-tight'>
        <CalendarDays aria-hidden='true' className='size-4 text-primary' />{t('home.renewals.title')}
      </h2>
      <div className='grid gap-3 lg:grid-cols-2'>
        {sources.map((source) => {
          const Icon = source.kind === 'domains' ? Globe : Server;
          return (
            <section key={source.kind} className='rounded-lg border bg-card text-card-foreground'>
              <h3 className='flex items-center gap-2 border-b px-4 py-3 text-sm font-medium'><Icon aria-hidden='true' className='size-4 text-primary' />{t(`inventory.${source.kind}.title`)}</h3>
              <ul className='grid grid-cols-3 divide-x'>
                {expiryStates.map((status) => {
                  const bucket = source[status];
                  const total = bucket.loading || bucket.error ? undefined : bucket.data?.meta.total;
                  return (
                    <li key={status} className='min-w-0'>
                      <Link to={`/${source.kind}?expiry=${status}`} className='group flex h-full flex-col justify-between gap-1 p-3 hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-4'>
                        <span className='flex items-center justify-between gap-1 text-xs leading-snug text-muted-foreground'>
                          {t(`home.renewals.status.${status}`)}<ArrowUpRight aria-hidden='true' className='hidden size-3 shrink-0 group-hover:text-primary sm:block' />
                        </span>
                        <span className={`block text-2xl font-semibold tabular-nums ${status === 'expired' && total ? 'text-destructive' : 'text-foreground'}`}>{total ?? '—'}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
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
                  <RecordLink to={`/${kind}/${encodeURIComponent(id)}`} className='wrap-anywhere'>{label}</RecordLink>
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
