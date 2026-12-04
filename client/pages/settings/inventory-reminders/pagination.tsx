import { useTranslation } from '@nocobase/i18n/client';
import { Button } from '#components/ui/button';

export function ReminderPagination({ page, hasMore, change }: { page: number; hasMore: boolean; change: (page: number) => void }) {
  const { t } = useTranslation();
  if (page === 1 && !hasMore) return null;
  return <div className='mt-4 flex items-center gap-2'>
    <Button type='button' variant='outline' size='sm' disabled={page === 1} onClick={() => change(page - 1)}>{t('inventoryReminders.previous')}</Button>
    <span className='text-sm tabular-nums text-muted-foreground'>{page}</span>
    <Button type='button' variant='outline' size='sm' disabled={!hasMore} onClick={() => change(page + 1)}>{t('inventoryReminders.next')}</Button>
  </div>;
}
