import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type FormEvent } from 'react';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { agentUpdateChannel } from '../../../shared/host-agent-update.js';
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import type { HostAgent } from './model.js';
import { mutationError, useAgentMutation } from './mutation.js';

function intervalValue(text: string) {
  if (text === '') return null;
  const value = Number(text);
  return /^\d+$/u.test(text) && Number.isSafeInteger(value) && value >= 5 && value <= 3_600 ? value : undefined;
}

export function ConfigurationForm({ agent }: { readonly agent: HostAgent }) {
  const { t } = useTranslation();
  const id = useId();
  const { intervalSeconds, revision } = agent.config;
  const [draft, setDraft] = useState<{ value: string; revision: number }>();
  const [originalRevision, setOriginalRevision] = useState('');
  const save = useAgentMutation<{ intervalSeconds: number | null; expectedRevision: number }>(agent.serverId, 'config');
  const value = draft?.value ?? intervalSeconds?.toString() ?? '';
  const parsed = intervalValue(value);
  const changed = parsed !== intervalSeconds;
  const stale = draft !== undefined && draft.revision !== revision;
  const retryOriginal = save.pending && save.attempt !== undefined;
  const restoring = save.pending && save.attempt === undefined;
  const restoredRevision = /^\d+$/u.test(originalRevision) ? Number(originalRevision) : undefined;
  const canSubmit = retryOriginal || (parsed !== undefined && (restoring ? Number.isSafeInteger(restoredRevision) : !stale && changed));
  const error = mutationError(save.error, save.pending, true);
  const expectedRevision = draft?.revision ?? revision;
  usePageLeave(changed || Boolean(save.attempt && save.pending), save.busy);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = save.pending && save.attempt ? save.attempt.input : canSubmit && parsed !== undefined ? {
      intervalSeconds: parsed, expectedRevision: restoring && restoredRevision !== undefined ? restoredRevision : expectedRevision,
    } : undefined;
    if (input && await save.run(input)) {
      setDraft(undefined);
      setOriginalRevision('');
    }
  }

  return (
    <form className='space-y-3 border-t pt-4' onSubmit={(event) => void submit(event)} noValidate>
      <h4 className='text-sm font-semibold'>{t('hostAgents.config.title')}</h4>
      <Field data-invalid={parsed === undefined || undefined}>
        <FieldLabel htmlFor={id}>{t('hostAgents.config.input')}</FieldLabel>
        <Input id={id} type='text' inputMode='numeric' maxLength={4} className='w-full sm:max-w-xs' value={value}
          onChange={(event) => setDraft({ value: event.currentTarget.value, revision: expectedRevision })} disabled={save.busy || Boolean(save.pending && save.attempt)}
          aria-invalid={parsed === undefined} aria-describedby={`${id}-hint${parsed === undefined ? ` ${id}-error` : ''}`} />
        <FieldDescription id={`${id}-hint`}>{t('hostAgents.config.hint')}</FieldDescription>
        {parsed === undefined ? <FieldError id={`${id}-error`}>{t('hostAgents.config.invalid')}</FieldError> : null}
      </Field>
      {restoring ? <Field>
        <FieldLabel htmlFor={`${id}-original-revision`}>{t('hostAgents.config.originalRevision')}</FieldLabel>
        <Input id={`${id}-original-revision`} type='text' inputMode='numeric' maxLength={16} className='sm:max-w-xs'
          value={originalRevision} onChange={(event) => setOriginalRevision(event.currentTarget.value)} disabled={save.busy}
          aria-describedby={`${id}-original-hint`} />
        <FieldDescription id={`${id}-original-hint`}>{t('hostAgents.errors.original')}</FieldDescription>
      </Field> : null}
      {error ? <p role='alert' className='text-sm text-destructive'>{t(error)}</p> : null}
      {stale && !save.pending ? <p role='status' className='text-sm text-muted-foreground'>{t('hostAgents.config.changed')}</p> : null}
      <div className='flex flex-wrap gap-2'>
        <PendingButton type='submit' size='sm' busy={save.busy} disabled={!canSubmit}>
          {t(save.pending ? 'hostAgents.retrySubmission' : 'hostAgents.config.save')}
        </PendingButton>
        {draft && !save.pending && (stale || changed) ? <Button type='button' variant='outline' size='sm' disabled={save.busy} onClick={() => setDraft(undefined)}>{t('hostAgents.config.reset')}</Button> : null}
      </div>
    </form>
  );
}

export function UpdateForm({ agent }: { readonly agent: HostAgent }) {
  const { t } = useTranslation();
  const id = useId();
  const [draft, setDraft] = useState<string>();
  const save = useAgentMutation<{ version: string | null } | { follow: true }>(agent.serverId, 'update');
  const manuallyManaged = agent.manualUpdate ?? Boolean(agent.update && agent.update.waveId == null);
  const activeTarget = agent.update?.enabled ? agent.update.version : '';
  const input = draft ?? activeTarget;
  const version = input.trim();
  const preview = agent.previewUpdates === true;
  const valid = agentUpdateChannel(version) === (preview ? 'preview' : 'stable');
  const invalid = Boolean(input && !valid);
  const error = mutationError(save.error, save.pending);
  usePageLeave(draft !== undefined && input !== activeTarget || Boolean(save.pending && save.attempt), save.busy);

  async function submit(target: string | null | { follow: true }) {
    if (await save.run(typeof target === 'object' && target !== null ? target : { version: target })) setDraft(undefined);
  }

  return (
    <form className='space-y-3 border-t pt-4' onSubmit={(event) => {
      event.preventDefault();
      if (save.pending && save.attempt) {
        const input = save.attempt.input;
        void submit('follow' in input ? input : input.version);
      } else if (valid && (version !== activeTarget || !manuallyManaged || save.pending)) void submit(version);
    }}>
      <h4 className='text-sm font-semibold'>{t('hostAgents.update.title')}</h4>
      <p className='text-sm text-muted-foreground'>{t(manuallyManaged ? 'hostAgents.update.manual' : 'hostAgents.update.follows')}</p>
      <Field data-invalid={invalid || undefined}>
        <FieldLabel htmlFor={id}>{t('hostAgents.update.version')}</FieldLabel>
        <Input id={id} type='text' maxLength={64} autoComplete='off' spellCheck={false} className='w-full sm:max-w-xs' value={input}
          onChange={(event) => setDraft(event.currentTarget.value)} disabled={save.busy || Boolean(save.pending && save.attempt)}
          aria-invalid={invalid} aria-describedby={`${id}-hint${invalid ? ` ${id}-error` : ''}`} />
        <FieldDescription id={`${id}-hint`}>{t(preview ? 'hostAgents.update.previewHint' : 'hostAgents.update.hint')}</FieldDescription>
        {invalid ? <FieldError id={`${id}-error`}>{t(preview ? 'hostAgents.update.previewInvalid' : 'hostAgents.update.invalid')}</FieldError> : null}
      </Field>
      {save.pending && !save.attempt ? <p className='text-sm text-muted-foreground'>{t('hostAgents.errors.original')}</p> : null}
      {error ? <p role='alert' className='text-sm text-destructive'>{t(error)}</p> : null}
      <div className='flex flex-wrap gap-2'>
        {save.pending && save.attempt ? <PendingButton type='submit' size='sm' busy={save.busy}>{t('hostAgents.retrySubmission')}</PendingButton> : (
          <>
            <PendingButton type='submit' size='sm' busy={save.busy} disabled={save.busy || !valid || version === activeTarget && manuallyManaged && !save.pending}>{t('hostAgents.update.assign')}</PendingButton>
            {agent.update?.enabled || save.pending ? <Button type='button' size='sm' variant='outline' disabled={save.busy} onClick={() => void submit(null)}>{t('hostAgents.update.pause')}</Button> : null}
            {manuallyManaged ? <Button type='button' size='sm' variant='outline' disabled={save.busy} onClick={() => void submit({ follow: true })}>{t('hostAgents.update.follow')}</Button> : null}
          </>
        )}
      </div>
    </form>
  );
}
