import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import type { InboxPartProps } from '@nocobase/app-plugin-notification-in-app/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactElement } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { RecordLink } from '#components/record-link';
import { Button } from '#components/ui/button';
import { Card, CardContent } from '#components/ui/card';
import { useListData } from '#hooks/use-list-data';
import { SettingsError, SettingsLoading } from '../shared.js';
import { ReminderPagination } from './pagination.js';
import { remindersApi, type Digest, type WithData } from './model.js';
import { inventoryRoutes } from '../../inventory/catalog.js';

export default function InventoryReminderDigest(): ReactElement {
  const { t } = useTranslation();
  const { dispatchId = '' } = useParams();
  const [params] = useSearchParams();
  const channel = params.get('channel') === 'email' ? 'email' : 'inbox';
  return (
    <PageContainer>
      <PageHeader title={t('inventoryReminders.digest.title')} description={t('inventoryReminders.digest.description')}
        actions={<Button variant='outline' nativeButton={false} render={<Link to='/inbox' />}>{t('inventoryReminders.digest.inbox')}</Button>} />
      <Card>
        <CardContent><ReminderDigestContents key={`${dispatchId}:${channel}`} dispatchId={dispatchId} channel={channel} /></CardContent>
      </Card>
    </PageContainer>
  );
}

function ReminderDigestContents({ dispatchId, channel }: { dispatchId: string; channel: 'inbox' | 'email' }): ReactElement {
  const { t, i18n } = useTranslation();
  const identity = useAuthorizationRevision();
  const [page, setPage] = useState(1);
  const read = useListData<WithData<Digest>>(`${remindersApi}/digests/${encodeURIComponent(dispatchId)}?page=${page}&channel=${channel}`, { identity });
  const digest = read.data?.data;
  const dateFormat = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeZone: 'UTC' });
  return (
    <div className='min-w-0 space-y-3'>
      <SettingsError error={read.error} retry={read.reload} />
      {read.loading ? <SettingsLoading /> : null}
      {!read.loading && !read.error && digest ? (
        <>
          <p className='text-sm text-muted-foreground'>{t('inventoryReminders.digest.date', { value: dateFormat.format(new Date(digest.date)) })}</p>
          {digest.items.length ? (
            <ul className='divide-y'>
              {digest.items.map((item) => (
                <li key={`${item.kind}:${item.id}:${item.offsetDays}`} className='flex flex-wrap items-center justify-between gap-2 py-3'>
                  <div className='min-w-0 space-y-1'>
                    <RecordLink className='wrap-anywhere' to={`/${inventoryRoutes[item.kind]}/${encodeURIComponent(item.id)}`}>{item.label}</RecordLink>
                    <p className='text-sm text-muted-foreground'>{t(`inventoryReminders.digest.${item.kind}`)}</p>
                  </div>
                  <div className='text-sm text-muted-foreground sm:text-right'>
                    <p>{t('inventoryReminders.digest.expiry', { value: dateFormat.format(new Date(item.expiresAt)) })}</p>
                    <p>{item.offsetDays === 0 ? t('inventoryReminders.digest.on') : t(item.offsetDays < 0 ? 'inventoryReminders.digest.before' : 'inventoryReminders.digest.after', { count: Math.abs(item.offsetDays) })}</p>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className='text-sm text-muted-foreground'>{t('inventoryReminders.digest.empty')}</p>}
          <ReminderPagination page={page} hasMore={digest.hasMore} change={setPage} />
        </>
      ) : null}
    </div>
  );
}

export function ReminderInboxBody({ entry }: InboxPartProps<null>) {
  const { t } = useTranslation();
  const target = entry.item.target;
  const dispatchId = target?.type === 'route'
    ? /^\/inventory-reminders\/([\da-f-]+)$/iu.exec(target.path)?.[1]
    : undefined;
  // 不持久化资源明细；打开消息时通过原有私有摘要 API 重新检查权限。
  return dispatchId ? (
    <ReminderDigestContents key={dispatchId} dispatchId={dispatchId} channel='inbox' />
  ) : <p className='text-sm text-muted-foreground'>{t('inventoryReminders.digest.empty')}</p>;
}
