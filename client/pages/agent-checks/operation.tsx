import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { PendingButton } from '#components/pending-button';
import { Alert, AlertDescription } from '#components/ui/alert';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '#components/ui/alert-dialog';
import { Button } from '#components/ui/button';
import { Input } from '#components/ui/input';
import { Field, FieldDescription, FieldLabel } from '#components/ui/field';
import { checkError, useCheckMutation, type Check } from './model.js';

export type CheckOperationKind = 'toggle' | 'delete';

export function CheckOperation({ record, kind, close }: { record: Check; kind: CheckOperationKind; close: () => void }) {
  const { t } = useTranslation();
  const remove = kind === 'delete';
  const action = remove ? 'delete' : record.enabled ? 'pause' : 'resume';
  const save = useCheckMutation(record.id, remove ? 'DELETE' : 'PATCH', kind);
  const [originalRevision, setOriginalRevision] = useState('');
  const [originalAction, setOriginalAction] = useState<'pause' | 'resume'>(record.enabled ? 'pause' : 'resume');
  const restoring = save.pending && !save.attempt;
  const revision = Number(originalRevision);
  const expectedRevision = restoring ? revision : record.revision;
  const valid = !restoring || /^[1-9]\d*$/u.test(originalRevision) && revision <= 2_147_483_647;

  async function proceed() {
    if (!valid) return;
    const next = remove ? { expectedRevision } : { enabled: restoring ? originalAction === 'resume' : !record.enabled, expectedRevision };
    if (await save.save(save.pending && save.attempt ? save.attempt : next)) close();
  }

  return (
    <AlertDialog open onOpenChange={(open) => { if (!open && save.beforeClose()) close(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t(`agentChecks.${action}`)}</AlertDialogTitle>
          <AlertDialogDescription>{t(`agentChecks.confirm.${action}`, { label: record.label })}</AlertDialogDescription>
        </AlertDialogHeader>
        {save.error ? <Alert variant='destructive'><AlertDescription>{t(checkError(save.error, save.pending))}</AlertDescription></Alert> : null}
        {restoring ? <Field>
          <FieldLabel htmlFor='agent-check-previous-revision'>{t('agentChecks.originalRevision')}</FieldLabel>
          <Input id='agent-check-previous-revision' value={originalRevision} inputMode='numeric' onChange={(event) => setOriginalRevision(event.currentTarget.value)} />
          <FieldDescription>{t('agentChecks.recovery')}</FieldDescription>
          {!remove ? <div className='flex flex-wrap gap-2'>
            <Button type='button' variant='outline' aria-pressed={originalAction === 'pause'} onClick={() => setOriginalAction('pause')}>{t('agentChecks.pause')}</Button>
            <Button type='button' variant='outline' aria-pressed={originalAction === 'resume'} onClick={() => setOriginalAction('resume')}>{t('agentChecks.resume')}</Button>
          </div> : null}
        </Field> : null}
        <AlertDialogFooter>
          <Button type='button' variant='outline' disabled={save.busy} onClick={close}>{t('settings.cancel')}</Button>
          <PendingButton type='button' variant={remove ? 'destructive' : 'default'} busy={save.busy} disabled={!valid} onClick={() => void proceed()}>
            {t(save.pending ? 'hostAgents.retrySubmission' : `agentChecks.${action}`)}
          </PendingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
