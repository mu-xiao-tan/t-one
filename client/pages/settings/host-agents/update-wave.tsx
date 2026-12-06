import { useApiClient, useClientApplication, useSubmission } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Field, FieldDescription, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { announceDataChange } from '#hooks/use-data-changes';
import { agentUpdateChannel } from '../../../../shared/host-agent-update.js';
import { usePageLeave } from '../../../routing/route-leave-boundary.js';
import { hostAgentPath, type WithData } from '../../host-agents/model.js';
import { mutationError } from '../../host-agents/mutation.js';
import { ConfirmAction } from '../shared.js';

interface WaveInput {
  readonly serverIds: readonly string[];
  readonly version: string | null;
}

interface WaveResult {
  readonly waveId: string;
  readonly serverIds: readonly string[];
}

const path = 'hostAgents/updateWaves';

export function UpdateWaveForm({ selected, invalidSelection, channel, onClear }: {
  readonly selected: readonly string[];
  readonly invalidSelection: boolean;
  readonly channel: 'preview' | 'stable' | 'mixed';
  readonly onClear: () => void;
}) {
  const { t } = useTranslation();
  const api = useApiClient();
  const { runtime } = useClientApplication();
  const { session } = useAuthentication();
  const submission = useSubmission({ scope: `${runtime.basename}:${session?.user.id}:${path}` });
  const [version, setVersion] = useState('');
  const [error, setError] = useState<unknown>();
  const [lastResult, setLastResult] = useState<WaveResult>();
  const [attempt, setAttempt] = useState<WaveInput>();
  const [pause, setPause] = useState<WaveInput>();
  const id = useId();
  const valid = agentUpdateChannel(version.trim()) === channel;
  const invalid = Boolean(version && !valid && channel !== 'mixed');
  const recover = submission.pending ? attempt : undefined;
  const count = recover?.serverIds.length ?? selected.length;
  const errorKey = mutationError(error, submission.pending);
  usePageLeave(Boolean(count && version || recover), submission.submitting);

  async function run(input: WaveInput) {
    if (submission.submitting) return;
    setError(undefined);
    try {
      const result = await submission.run(input, (key, signal, snapshot) => {
        setAttempt(snapshot);
        return api.request<WithData<WaveResult>, WaveInput>({ path, method: 'POST', json: snapshot, signal, headers: { 'Idempotency-Key': key } });
      });
      if (result) {
        setLastResult(result.data);
        setVersion('');
        setPause(undefined);
        onClear();
      }
    } catch (failure) {
      setError(failure);
    } finally {
      announceDataChange({ scopes: input.serverIds.map(hostAgentPath) });
    }
  }

  if (!count && !submission.pending && !lastResult) return null;
  return (
    <div className='space-y-3 rounded-md border p-3'>
      {lastResult ? <p role='status' className='text-sm wrap-anywhere'>{t('hostAgents.wave.accepted', { id: lastResult.waveId, count: lastResult.serverIds.length })}</p> : null}
      {count || submission.pending ? <form className='space-y-3' onSubmit={(event) => {
        event.preventDefault();
        if (recover) void run(recover);
        else if (selected.length && !invalidSelection && valid) void run({ serverIds: selected.toSorted(), version: version.trim() });
      }}>
        <div>
          <h3 className='text-sm font-semibold'>{t('hostAgents.wave.title')}</h3>
          <p className='text-sm text-muted-foreground'>{t('hostAgents.wave.selected', { count })}</p>
        </div>
        {invalidSelection && !recover ? <div className='space-y-2'>
          <p role='alert' className='text-sm text-destructive'>{t('hostAgents.wave.selectionChanged')}</p>
          <Button type='button' size='sm' variant='outline' onClick={onClear}>{t('hostAgents.wave.clearSelection')}</Button>
        </div> : null}
        {submission.pending && !recover ? <p className='text-sm text-muted-foreground'>{t('hostAgents.errors.original')}</p> : null}
        {recover ? <PendingButton type='submit' size='sm' busy={submission.submitting}>{t('hostAgents.retrySubmission')}</PendingButton> : <>
          <Field data-invalid={invalid || undefined}>
            <FieldLabel htmlFor={id}>{t('hostAgents.update.version')}</FieldLabel>
            <Input id={id} className='w-full sm:max-w-xs' type='text' autoComplete='off' spellCheck={false} maxLength={64} value={version}
              disabled={submission.submitting || channel === 'mixed'} onChange={(event) => setVersion(event.currentTarget.value)}
              aria-invalid={invalid} aria-describedby={`${id}-hint${invalid ? ` ${id}-error` : ''}`} />
            <FieldDescription id={`${id}-hint`}>{t(channel === 'mixed' ? 'hostAgents.wave.mixedChannels' : channel === 'preview' ? 'hostAgents.update.previewHint' : 'hostAgents.update.hint')}</FieldDescription>
            {invalid ? <FieldError id={`${id}-error`}>{t(channel === 'preview' ? 'hostAgents.update.previewInvalid' : 'hostAgents.update.invalid')}</FieldError> : null}
          </Field>
          <div className='flex flex-wrap gap-2'>
            <PendingButton type='submit' size='sm' busy={submission.submitting} disabled={!selected.length || invalidSelection || !valid}>{t('hostAgents.wave.assign')}</PendingButton>
            <Button type='button' size='sm' variant='outline' disabled={!selected.length || invalidSelection || submission.submitting} onClick={() => setPause({ serverIds: selected.toSorted(), version: null })}>{t('hostAgents.wave.pause')}</Button>
          </div>
        </>}
        {errorKey && !pause ? <p role='alert' className='text-sm text-destructive'>{t(errorKey)}</p> : null}
      </form> : null}
      <ConfirmAction open={!!pause} title={t('hostAgents.wave.confirmTitle')}
        description={t('hostAgents.wave.confirmHint', { count: pause?.serverIds.length ?? 0 })}
        confirmLabel={t('hostAgents.wave.pause')} busy={submission.submitting}
        error={errorKey && pause ? <p role='alert' className='text-sm text-destructive'>{t(errorKey)}</p> : null}
        onCancel={() => setPause(undefined)} onConfirm={() => { if (pause) void run(pause); }} />
    </div>
  );
}
