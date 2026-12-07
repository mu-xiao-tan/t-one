import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { PendingButton } from '#components/pending-button';
import { Alert, AlertDescription } from '#components/ui/alert';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '#components/ui/alert-dialog';
import { Button } from '#components/ui/button';
import { AgentStamp } from '../host-agents/status.js';
import { checkError, useCheckWrite, type CheckNotification, type CheckRecipient, type RetireLegacy } from './model.js';

export function CheckRecipientActions({ path, revision, recipient }: { readonly path: string; readonly revision: number; readonly recipient: CheckRecipient }) {
  const { t } = useTranslation();
  const { retirement, retiredLegacyAt, name, id } = recipient;
  const [confirm, setConfirm] = useState<RetireLegacy>();
  const retire = useCheckWrite<RetireLegacy>(`${path}/retireLegacy`, 'POST', 'retireLegacy');
  const notify = useCheckWrite<CheckNotification>(`${path}/notification`, 'PATCH', 'notification');
  const retry = retire.pending && retire.attempt;
  const current = retirement ? { expectedRevision: revision, expectedPolicyRevision: retirement.policyRevision, legacyKey: retirement.legacyKey } : undefined;
  const input = retry || confirm;
  if (!recipient.canConfigure) return null;
  return <div className='space-y-2 rounded-md border p-3'>
    {retiredLegacyAt ? <p className='text-sm text-muted-foreground'>{t('agentChecks.retirement.retired')} · <AgentStamp value={retiredLegacyAt} /></p> : null}
    <p className='text-sm text-muted-foreground'>{t('agentChecks.notification.hint')}</p>
    <div className='flex flex-wrap items-center gap-2'>
      <PendingButton type='button' variant='outline' busy={notify.busy} aria-pressed={recipient.notify}
        onClick={() => void notify.save(notify.pending && notify.attempt ? notify.attempt : { expectedRevision: revision, notify: !recipient.notify })}>
        {t(notify.pending ? 'hostAgents.retrySubmission' : recipient.notify ? 'agentChecks.notification.disable' : 'agentChecks.notification.enable')}
      </PendingButton>
      {current || retry ? <Button type='button' variant='outline' disabled={notify.busy} onClick={() => setConfirm(retry || current)}>
        {t('agentChecks.retirement.action')}
      </Button> : null}
    </div>
    {notify.error ? <p role='alert' className='text-sm text-destructive'>{t(checkError(notify.error, notify.pending))}</p> : null}
    {confirm && input ? <AlertDialog open onOpenChange={(open) => { if (!open && retire.beforeClose()) setConfirm(undefined); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('agentChecks.retirement.action')}</AlertDialogTitle>
          <AlertDialogDescription>{t('agentChecks.retirement.confirm', { server: name || id, target: input.legacyKey.slice(input.legacyKey.indexOf(':') + 1) })}</AlertDialogDescription>
        </AlertDialogHeader>
        {retire.error ? <Alert variant='destructive'><AlertDescription>{t(checkError(retire.error, retire.pending))}</AlertDescription></Alert> : null}
        <AlertDialogFooter>
          <Button type='button' variant='outline' disabled={retire.busy} onClick={() => setConfirm(undefined)}>{t('settings.cancel')}</Button>
          <PendingButton type='button' variant='destructive' busy={retire.busy} onClick={() => {
            void retire.save(input).then((saved) => { if (saved) setConfirm(undefined); });
          }}>
            {t(retire.pending ? 'hostAgents.retrySubmission' : 'agentChecks.retirement.action')}
          </PendingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog> : null}
  </div>;
}
