import { ApiClientError } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { useParams } from 'react-router';
import { FeedbackForm } from '#components/feedback-form';
import { PendingButton } from '#components/pending-button';
import { RouteDialog } from '#components/route-dialog';
import { useRouteOverlay } from '#components/use-route-overlay';
import { Button } from '#components/ui/button';
import { Field, FieldDescription, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { AccessFeedback, OverlayCancel, ReadFeedback, SignInAgain } from '../inventory/feedback.js';
import { useInventoryAccess } from '../inventory/model.js';
import { CheckFields } from './fields.js';
import { checkDraft, checkValues, targetFields, type CheckDraft } from './form-values.js';
import { LegacyTargets } from './legacy.js';
import { checkApi, checkError, checkPath, useCheckMutation, useCheckRead, useConfigureChecks, type Candidate, type Check, type WithData } from './model.js';

export default function AgentCheckForm() {
  const { t } = useTranslation();
  const { checkId } = useParams();
  const view = useInventoryAccess('servers', 'view');
  const configure = useConfigureChecks();
  const allowed = view.can && configure.can;
  const record = useCheckRead<WithData<Check>>(checkPath(checkId ?? ''), allowed && Boolean(checkId));
  const candidates = useCheckRead<WithData<Candidate[]>>(`${checkApi}/targets`, allowed);
  const title = t(checkId ? 'agentChecks.edit' : 'agentChecks.new');
  let body;
  if (!view.can || !configure.can) body = <AccessFeedback access={!view.can ? view : configure} />;
  else if (checkId && (record.error || !record.data)) body = <ReadFeedback error={record.error} retry={record.reload} />;
  else if (record.data && !record.data.data.canManage) body = <p role='alert'>{t('inventory.errors.forbidden')}</p>;
  else if (candidates.error || !candidates.data) body = <ReadFeedback error={candidates.error} retry={candidates.reload} />;
  else return <EditCheck key={checkId ?? 'new'} title={title} check={record.data?.data} candidates={candidates.data.data} />;
  return <RouteDialog title={title} footer={<OverlayCancel />}>{body}</RouteDialog>;
}

function EditCheck({ title, check, candidates }: { readonly title: string; readonly check?: Check; readonly candidates: readonly Candidate[] }) {
  const { t } = useTranslation();
  const formId = useId();
  const revisionId = useId();
  const [initial, setInitial] = useState(() => ({ fields: checkDraft(check), revision: check?.revision }));
  const [draft, setDraft] = useState<CheckDraft>(initial.fields);
  const [legacy, setLegacy] = useState(false);
  const [originalRevision, setOriginalRevision] = useState('');
  const save = useCheckMutation(check?.id, check ? 'PATCH' : 'POST', 'edit');
  const recovering = save.pending && !save.attempt;
  const retry = save.pending ? save.attempt : undefined;
  const revision = recovering && check ? Number(originalRevision) : initial.revision;
  const validRevision = !check || !recovering || /^[1-9]\d*$/u.test(originalRevision) && Number(originalRevision) <= 2_147_483_647;
  const stale = initial.revision !== check?.revision;
  const disabled = !retry && (!draft.serverIds.length || !validRevision || stale && !recovering);
  const agents = new Map(candidates.map((server) => [server.id, server]));
  for (const { id, name, os } of check?.recipients ?? []) if (!agents.has(id)) agents.set(id, { id, name, os });
  const servers = [...agents.values()].sort((a, b) => (a.name || a.id).localeCompare(b.name || b.id));

  async function submit(close: () => Promise<void>) {
    if (disabled) return;
    const values = checkValues(draft);
    if (await save.save(retry ?? (revision === undefined ? values : { ...values, expectedRevision: revision }))) await close();
  }

  return (
    <RouteDialog title={title} beforeClose={save.beforeClose} footer={<>
      <OverlayCancel disabled={save.busy} />
      <PendingButton type='submit' form={formId} busy={save.busy} disabled={disabled}>{t(save.pending ? 'hostAgents.retrySubmission' : 'settings.save')}</PendingButton>
    </>}>
      <CheckFeedbackForm id={formId} values={() => draft} savedValues={initial.fields} submitting={save.busy} submit={submit}
        error={save.error} errorContent={save.error ? <><p>{t(checkError(save.error, save.pending))}</p>{save.error instanceof ApiClientError && save.error.status === 401 ? <SignInAgain /> : null}</> : undefined}
        fieldMessage={(violation) => violation.field.startsWith('target.host') ? t('agentChecks.hostHint')
          : violation.field.startsWith('target.name') ? t(draft.match ? 'agentChecks.commandNameHint' : 'agentChecks.processHint')
            : violation.field.startsWith('target.path') ? t('agentChecks.pathHint')
              : violation.field.startsWith('target.statusMax') && Number(draft.statusMax) < Number(draft.statusMin) ? t('agentChecks.reversedStatus')
                : t('agentChecks.invalidField')}>
        {!check && candidates.length > 0 && !retry ? <div className='rounded-md border bg-muted/30 p-3'>
          <Button type='button' variant='ghost' aria-expanded={legacy} disabled={save.busy} onClick={() => setLegacy(!legacy)}>{t('agentChecks.importLegacy')}</Button>
          {legacy ? <LegacyTargets servers={candidates} onChoose={({ label, target }, serverId) => {
            setDraft((previous) => ({ ...previous, ...targetFields(target), label, serverIds: [serverId] }));
            setLegacy(false);
          }} /> : null}
        </div> : null}
        <fieldset disabled={save.busy || Boolean(retry)}><CheckFields draft={draft} change={(patch) => setDraft((previous) => ({ ...previous, ...patch }))} servers={servers} /></fieldset>
        {recovering ? check ? <Field>
          <FieldLabel htmlFor={revisionId}>{t('agentChecks.originalRevision')}</FieldLabel>
          <Input id={revisionId} inputMode='numeric' value={originalRevision} onChange={(event) => setOriginalRevision(event.currentTarget.value)} />
          <FieldDescription>{t('agentChecks.recovery')}</FieldDescription>
        </Field> : <p role='status' className='text-sm text-muted-foreground'>{t('agentChecks.recovery')}</p> : null}
        {stale && !save.pending ? <div className='space-y-2'>
          <p role='status' className='text-sm text-muted-foreground'>{t('agentChecks.conflict')}</p>
          <Button type='button' variant='outline' onClick={() => {
            const fields = checkDraft(check);
            setInitial({ fields, revision: check?.revision });
            setDraft(fields);
          }}>{t('hostAgents.config.reset')}</Button>
        </div> : null}
      </CheckFeedbackForm>
    </RouteDialog>
  );
}

function CheckFeedbackForm({ submit, ...props }: Omit<React.ComponentProps<typeof FeedbackForm>, 'onSubmit'> & {
  readonly submit: (close: () => Promise<void>) => Promise<void>;
}) {
  const { close } = useRouteOverlay();
  return <FeedbackForm {...props} className='space-y-4' onSubmit={() => submit(close)} />;
}
