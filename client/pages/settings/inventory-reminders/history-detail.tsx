import { ApiClientError, useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { PendingButton } from '#components/pending-button';
import { RecordLink } from '#components/record-link';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/ui/dialog';
import { Field, FieldLabel } from '#components/ui/field';
import { Textarea } from '#components/ui/textarea';
import { useListData } from '#hooks/use-list-data';
import { inventoryRoutes } from '../../inventory/catalog.js';
import { SettingsError, SettingsLoading } from '../shared.js';
import { ReminderPagination } from './pagination.js';
import { remindersApi, type Delivery, type DispatchStatus, type HistoryDetail, type WithData } from './model.js';

export function ReminderHistoryDetail({ id, identity, root, close, refreshList }: {
  id: string; identity: unknown; root: boolean; close: () => void; refreshList: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Delivery['status']>();
  const path = `${remindersApi}/history/${id}`;
  const { data, loading, error, reload } = useListData<WithData<HistoryDetail>>(`${path}?page=${page}`, { identity });
  const detail = data?.data;
  const hasInFlight = detail?.channels.some(({ status }) => status === 'claimed' || status === 'queued');
  useEffect(() => {
    if (!hasInFlight || loading || error) return;
    const timer = setTimeout(() => { reload(); refreshList(); }, 3_000);
    return () => clearTimeout(timer);
  }, [hasInFlight, loading, error, reload, refreshList]);
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  return <Dialog open onOpenChange={(open) => { if (!open) close(); }}>
    <DialogContent className='sm:max-w-2xl'>
      <DialogHeader>
        <DialogTitle>{t('inventoryReminders.history.detailTitle')}</DialogTitle>
        <DialogDescription>{t('inventoryReminders.history.detailHint')}</DialogDescription>
      </DialogHeader>
      <SettingsError error={error} retry={reload} />
      {loading && !detail ? <SettingsLoading /> : null}
      {result ? <p role='status' className='text-sm text-muted-foreground'>{t('inventoryReminders.history.retryResult', { status: t(`inventoryReminders.status.${result}`) })}</p> : null}
      {!error && detail ? <>
        <SummaryResources items={detail.items} />
        <ReminderPagination page={page} hasMore={detail.hasMore} change={setPage} />
        <div className='space-y-3'>
          <h3 className='font-medium'>{t('inventoryReminders.history.channels')}</h3>
          {detail.channels.map(({ channel, status, deliveries }) => <section key={channel} className='space-y-2 rounded-lg border p-3'>
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <h4 className='font-medium'>{t(`inventoryReminders.history.${channel}`)}</h4>
              <DeliveryStatus status={status} />
            </div>
            {status === 'unknown' ? <p className='text-muted-foreground'>{t('inventoryReminders.history.unknown')}</p> : null}
            {!deliveries.length ? <p className='text-muted-foreground'>{t('inventoryReminders.history.noDelivery')}</p> : null}
            {deliveries.map((delivery) => <div key={delivery.id} className='space-y-2 border-t pt-2'>
              <PlatformDelivery delivery={delivery} dates={dates} root={root} />
              {delivery.retryable && !loading ? <RetryDelivery path={`${path}/deliveries/${delivery.id}/retry`} delivery={delivery} onRetried={(status) => {
                setResult(status); reload(); refreshList();
              }} /> : null}
            </div>)}
          </section>)}
        </div>
      </> : null}
      <DialogFooter>
        <Button type='button' variant='outline' disabled={loading} onClick={() => { reload(); refreshList(); }}>{t('inventoryReminders.reload')}</Button>
        <DialogClose render={<Button type='button' variant='outline' />}>{t('inventoryReminders.history.close')}</DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>;
}

function SummaryResources({ items }: { items: HistoryDetail['items'] }) {
  const { t, i18n } = useTranslation();
  const dates = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' });
  return <section>
    <h3 className='font-medium'>{t('inventoryReminders.history.resources')}</h3>
    <ul className='divide-y'>
      {items.map(({ id, kind, label, expiresAt, offsetDays, channels }) => <li key={`${kind}:${id}:${offsetDays}`} className='space-y-1 py-2'>
        <RecordLink className='wrap-anywhere' to={`/${inventoryRoutes[kind]}/${encodeURIComponent(id)}`}>{label}</RecordLink>
        <div className='flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground'>
          <span>{t(`inventoryReminders.digest.${kind}`)}</span>
          <span>{t('inventoryReminders.digest.expiry', { value: dates.format(new Date(expiresAt)) })}</span>
          <span>{offsetDays === 0 ? t('inventoryReminders.digest.on') : t(offsetDays < 0 ? 'inventoryReminders.digest.before' : 'inventoryReminders.digest.after', { count: Math.abs(offsetDays) })}</span>
          {channels.map((channel) => <StatusBadge key={channel} size='sm'>{t(`inventoryReminders.history.${channel}`)}</StatusBadge>)}
        </div>
      </li>)}
    </ul>
  </section>;
}

function DeliveryStatus({ status }: { status: Delivery['status'] | DispatchStatus }) {
  const { t } = useTranslation();
  return <StatusBadge size='sm' tone={status === 'accepted' ? 'success' : status === 'failed' || status === 'unknown' ? 'warning' : 'neutral'}>{t(`inventoryReminders.status.${status}`)}</StatusBadge>;
}

function PlatformDelivery({ delivery, dates, root }: { delivery: Delivery; dates: Intl.DateTimeFormat; root: boolean }) {
  const { t } = useTranslation();
  return <div className='space-y-1'>
    <div className='flex flex-wrap items-center gap-2'>
      <span className='min-w-0 wrap-anywhere font-medium'>{delivery.channelName} · {delivery.provider}</span>
      <DeliveryStatus status={delivery.status} />
    </div>
    <p className='text-muted-foreground'>{t('inventoryReminders.history.attempts', { count: delivery.attemptCount })} · {t('inventoryReminders.history.lastUpdate', { value: dates.format(new Date(delivery.updatedAt)) })}</p>
    {delivery.errorCategory ? <p className='text-muted-foreground'>{t(`inventoryReminders.history.failureCategory.${delivery.errorCategory}`)}</p> : null}
    {delivery.nextRunAt ? <p className='text-muted-foreground'>{t('inventoryReminders.history.nextAttempt', { value: dates.format(new Date(delivery.nextRunAt)) })}</p> : null}
    {root ? <Link className='inline-block underline underline-offset-4' to={`/settings/notifications?tab=deliveries&range=all&delivery=${encodeURIComponent(delivery.id)}`}>
      {t('inventoryReminders.history.platformDelivery')}
    </Link> : null}
  </div>;
}

function RetryDelivery({ path, delivery, onRetried }: { path: string; delivery: Delivery; onRetried: (status: Delivery['status']) => void }) {
  const { t } = useTranslation();
  const api = useApiClient();
  const id = useId();
  const lockRef = useRef(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'retryFailed' | 'notRetryable'>();

  async function retry(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lockRef.current || !reason.trim()) return;
    lockRef.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const { data } = await api.request<WithData<Delivery>>({ path, method: 'POST', json: { reason: reason.trim(), attemptCount: delivery.attemptCount, updatedAt: delivery.updatedAt } });
      setReason('');
      onRetried(data.status);
    } catch (error) {
      setFailure(error instanceof ApiClientError && error.reason === 'REMINDER_DELIVERY_NOT_RETRYABLE' ? 'notRetryable' : 'retryFailed');
    } finally {
      lockRef.current = false;
      setBusy(false);
    }
  }

  return <form className='space-y-2' onSubmit={(event) => void retry(event)}>
    <Field>
      <FieldLabel htmlFor={id}>{t('inventoryReminders.history.retryReason')}</FieldLabel>
      <Textarea id={id} required maxLength={500} rows={2} disabled={busy} value={reason} onChange={(event) => setReason(event.target.value)} />
      <p className='text-sm text-muted-foreground'>{t('inventoryReminders.history.retryHint')}</p>
    </Field>
    {failure ? <p role='alert' className='text-destructive'>{t(`inventoryReminders.history.${failure}`)}</p> : null}
    <PendingButton type='submit' busy={busy} pendingLabel={t('inventoryReminders.status.retrying')} disabled={busy || !!failure || !reason.trim()}>{t('inventoryReminders.history.retry')}</PendingButton>
  </form>;
}
