import { ApiClientError, useApiClient, useClientApplication, useSubmission } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '#components/ui/dialog';
import { remindersApi, type ScanResult, type WithData } from './model.js';

const path = `${remindersApi}/scan`;

export function ReminderScan({ onScanned }: { onScanned: () => void }) {
  const { t } = useTranslation();
  const api = useApiClient();
  const { runtime } = useClientApplication();
  const { session } = useAuthentication();
  const submission = useSubmission({ scope: `${runtime.basename}:${session?.user.id}:${path}` });
  const [open, setOpen] = useState(false);
  const [failure, setFailure] = useState<'scanFailed' | 'scanExpired'>();
  const [result, setResult] = useState<ScanResult>();

  async function scan() {
    setFailure(undefined);
    setResult(undefined);
    try {
      const result = await submission.run({}, (key, signal) => api.request<WithData<ScanResult>>({
        path, method: 'POST', headers: { 'Idempotency-Key': key }, signal,
      }));
      if (!result) return;
      setResult(result.data);
      setOpen(false);
      onScanned();
    } catch (error) {
      setFailure(error instanceof ApiClientError && error.reason === 'OPERATION_EXPIRED' ? 'scanExpired' : 'scanFailed');
    }
  }

  return <div className='space-y-2'>
    <Dialog open={open} onOpenChange={(next) => { if (!submission.submitting) setOpen(next); }}>
      <DialogTrigger render={<Button type='button' variant='outline' size='sm' />}>{t('inventoryReminders.history.scan')}</DialogTrigger>
      <DialogContent showCloseButton={!submission.submitting}>
        <DialogHeader>
          <DialogTitle>{t('inventoryReminders.history.scanTitle')}</DialogTitle>
          <DialogDescription>{t('inventoryReminders.history.scanHint')}</DialogDescription>
        </DialogHeader>
        {failure ? <p role='alert' className='text-sm text-destructive'>{t(`inventoryReminders.history.${failure}`)}</p> : null}
        <DialogFooter>
          <DialogClose render={<Button type='button' variant='outline' disabled={submission.submitting} />}>{t('inventoryReminders.history.cancel')}</DialogClose>
          <PendingButton type='button' busy={submission.submitting} pendingLabel={t('inventoryReminders.history.scanning')} disabled={submission.submitting || failure === 'scanExpired'} onClick={() => void scan()}>
            {t('inventoryReminders.history.scan')}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    {result ? <p role='status' className='text-sm text-muted-foreground'>
      {t(`inventoryReminders.history.scanResult.${result.status}`)}{' '}
      {result.status === 'planned' && result.events !== null && result.summaries !== null ? t('inventoryReminders.history.scanResult.counts', { events: result.events, summaries: result.summaries }) : null}
    </p> : null}
  </div>;
}
