import { ApiClientError, useApiClient, useClientApplication, useSubmission, useToaster } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type ReactNode } from 'react';
import { PendingButton } from '#components/pending-button';
import { Alert, AlertDescription } from '#components/ui/alert';
import {
  AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
  AlertDialogTrigger,
} from '#components/ui/alert-dialog';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '#components/ui/dialog';
import { Field, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { announceDataChange } from '#hooks/use-data-changes';
import type { DockerConfirm, DockerConfirmUpdates, DockerConfirmUpdatesResponse, DockerWindow } from '../../../server/routes/agent-docker-schemas.js';
import type { WithData } from '../host-agents/model.js';
import { mutationError } from '../host-agents/mutation.js';
import type { DockerObservedRow } from './container.js';

function useDockerMutation<Input, Output>(path: string, actionPath: string, method: 'PUT' | 'POST') {
  const api = useApiClient();
  const { runtime } = useClientApplication();
  const { session } = useAuthentication();
  const endpoint = `${path}/${actionPath}`;
  const submission = useSubmission({ scope: `${runtime.basename}:${session?.user.id}:${endpoint}` });
  const [error, setError] = useState<unknown>();
  const [snapshot, setSnapshot] = useState<Input>();

  async function run(json: Input) {
    setError(undefined);
    try {
      const result = await submission.run(json, (key, signal, input) => {
        setSnapshot(input);
        return api.request<WithData<Output>, Input>({ path: endpoint, method,
          json: input, signal, headers: { 'Idempotency-Key': key } });
      });
      if (result) {
        announceDataChange({ scopes: [path, `${path}/executions`, 'agentDockerWorkflows/executions'] });
        return result.data;
      }
    } catch (failure) {
      setError(failure);
    }
  }

  const reason = error instanceof ApiClientError ? error.reason : undefined;
  const translated = reason === 'AGENT_DOCKER_CHANGED' ? 'agentDocker.errors.changed'
    : reason === 'AGENT_DOCKER_WINDOW_INVALID' ? 'agentDocker.errors.window'
      : reason === 'AGENT_DOCKER_QUEUE_FULL' ? 'agentDocker.errors.queue' : mutationError(error, submission.pending);
  return { run, busy: submission.submitting, pending: submission.pending, snapshot, translated };
}

export function DockerConfirmDialog({ path, row, digest }: {
  readonly path: string; readonly row: DockerObservedRow; readonly digest: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [candidate, setCandidate] = useState({ containerId: row.containerId, sourceId: row.sourceId, digest });
  const [image, setImage] = useState(row.candidateImage);
  const mutation = useDockerMutation<DockerConfirm, { id: string }>(path, `${row.target}/confirmUpdate`, 'POST');
  const input = mutation.pending && mutation.snapshot ? mutation.snapshot : candidate;
  async function submit() {
    if (await mutation.run(input)) setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={(value) => {
      if (mutation.busy) return;
      if (value && !mutation.pending) {
        setCandidate({ containerId: row.containerId, sourceId: row.sourceId, digest });
        setImage(row.candidateImage);
      }
      setOpen(value);
    }}>
      <DialogTrigger render={<Button type='button' size='sm' variant='outline' />}>{t('agentDocker.confirm.action')}</DialogTrigger>
      <DialogContent showCloseButton={!mutation.busy}>
        <DialogHeader>
          <DialogTitle>{t('agentDocker.confirm.title', { name: row.name })}</DialogTitle>
          <DialogDescription>{t('agentDocker.confirm.description')}</DialogDescription>
        </DialogHeader>
        {image ? <div className='min-w-0 space-y-1'>
          <p className='text-sm font-medium'>{t('agentDocker.candidateImage')}</p>
          <p className='font-mono text-sm wrap-anywhere'>{image}</p>
        </div> : null}
        <p className='font-mono text-sm wrap-anywhere'>{input.digest}</p>
        <DockerMutationError message={mutation.translated} />
        <DialogFooter>
          <Button type='button' variant='outline' disabled={mutation.busy} onClick={() => setOpen(false)}>{t('actions.cancel')}</Button>
          <PendingButton type='button' busy={mutation.busy} onClick={() => void submit()}>
            {t(mutation.pending ? 'agentDocker.retry' : 'agentDocker.confirm.submit')}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type BatchCandidate = DockerConfirmUpdates['targets'][number] & {
  name: string; image: string; candidateImage?: string;
};

export function DockerBatchConfirmDialog({ path, rows }: {
  readonly path: string; readonly rows: readonly DockerObservedRow[];
}) {
  const { t } = useTranslation();
  const toaster = useToaster();
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<BatchCandidate[]>([]);
  const mutation = useDockerMutation<DockerConfirmUpdates, DockerConfirmUpdatesResponse>(path, 'confirmUpdates', 'POST');

  function changeOpen(value: boolean) {
    if (mutation.busy) return;
    if (value && (!mutation.pending || candidates.length === 0)) {
      setCandidates(rows.flatMap(({ target, containerId, sourceId, name, image, candidateImage, eligibility, remoteDigest }) =>
        eligibility === 'eligible' && remoteDigest ? [{ target, containerId, sourceId, digest: remoteDigest, name, image, candidateImage }] : []));
    }
    setOpen(value);
  }

  async function submit() {
    if (!candidates.length) return;
    const input = { targets: candidates.map(({ target, containerId, sourceId, digest }) => ({ target, containerId, sourceId, digest })) };
    const queued = await mutation.run(input);
    if (!queued) return;
    toaster.show({ type: 'success', title: t('agentDocker.batch.queued', { count: queued.ids.length }) });
    setOpen(false);
  }

  if (!rows.length && !open && !mutation.pending) return null;
  return (
    <AlertDialog open={open} onOpenChange={changeOpen}>
      <AlertDialogTrigger render={<Button type='button' size='sm' variant='outline' />}>
        {t(!rows.length && mutation.pending ? 'agentDocker.retry' : 'agentDocker.batch.action')}
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('agentDocker.batch.title')}</AlertDialogTitle>
          <AlertDialogDescription>{t('agentDocker.batch.description')}</AlertDialogDescription>
        </AlertDialogHeader>
        <ul className='min-w-0 space-y-3'>
          {candidates.map(({ target, name, image, candidateImage, digest }) => (
            <li key={target} className='min-w-0 space-y-1 rounded-md border p-3 text-sm wrap-anywhere'>
              <p className='font-medium'>{name}</p>
              <dl className='space-y-1 text-xs'>
                <dt>{t(candidateImage ? 'agentDocker.candidateImage' : 'agentDocker.image')}</dt>
                <dd className='font-mono'>{candidateImage ?? image}</dd>
                <dt>{t('agentDocker.remoteDigest')}</dt>
                <dd className='font-mono'>{digest}</dd>
              </dl>
            </li>
          ))}
        </ul>
        <DockerMutationError message={mutation.translated} />
        <AlertDialogFooter>
          <AlertDialogCancel disabled={mutation.busy}>{t('actions.cancel')}</AlertDialogCancel>
          <PendingButton type='button' busy={mutation.busy} disabled={!candidates.length} onClick={() => void submit()}>
            {t(mutation.pending ? 'agentDocker.retry' : 'agentDocker.confirm.submit')}
          </PendingButton>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function DockerPolicyDialog({ path, row, allowEnable }: {
  readonly path: string; readonly row: DockerObservedRow; readonly allowEnable: boolean;
}) {
  const { t } = useTranslation();
  const fieldId = useId();
  const formId = useId();
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(row.window !== null);
  const defaults = { start: '02:00', end: '04:00', timeZone: 'UTC' };
  const [window, setWindow] = useState<DockerWindow>(row.window ?? defaults);
  const mutation = useDockerMutation<{ window: DockerWindow | null }, { ok: true }>(path, `${row.target}/autoUpdate`, 'PUT');
  const locked = mutation.busy || (mutation.pending && mutation.snapshot !== undefined);
  async function submit() {
    if (enabled && !allowEnable && !mutation.pending) return;
    const input = (mutation.pending && mutation.snapshot) || { window: enabled ? window : null };
    if (await mutation.run(input)) setOpen(false);
  }
  return (
    <Dialog open={open} onOpenChange={(value) => {
      if (mutation.busy) return;
      if (value && !mutation.pending) { setEnabled(row.window !== null); setWindow(row.window ?? defaults); }
      setOpen(value);
    }}>
      <DialogTrigger render={<Button type='button' size='sm' variant='outline' />}>{t('agentDocker.policy.action')}</DialogTrigger>
      <DialogContent showCloseButton={!mutation.busy}>
        <DialogHeader>
          <DialogTitle>{t('agentDocker.policy.title', { name: row.name })}</DialogTitle>
          <DialogDescription>{t('agentDocker.policy.description')}</DialogDescription>
        </DialogHeader>
        <form id={formId} className='space-y-3' onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}>
          <div className='flex items-center gap-2'>
            <Checkbox id={fieldId} checked={enabled} disabled={locked || (!allowEnable && !enabled)} onCheckedChange={setEnabled} />
            <FieldLabel htmlFor={fieldId}>{t('agentDocker.policy.enable')}</FieldLabel>
          </div>
          {enabled ? <div className='grid grid-cols-2 gap-3'>
            <DockerWindowField label={t('agentDocker.policy.start')}><Input type='time' required value={window.start} disabled={locked} onChange={(e) => setWindow({ ...window, start: e.target.value })} /></DockerWindowField>
            <DockerWindowField label={t('agentDocker.policy.end')}><Input type='time' required value={window.end} disabled={locked} onChange={(e) => setWindow({ ...window, end: e.target.value })} /></DockerWindowField>
            <div className='col-span-2'><DockerWindowField label={t('agentDocker.policy.timeZone')}>
              <Input required maxLength={80} value={window.timeZone} disabled={locked} onChange={(e) => setWindow({ ...window, timeZone: e.target.value })} />
            </DockerWindowField></div>
          </div> : null}
          <DockerMutationError message={mutation.translated} />
        </form>
        <DialogFooter>
          <Button type='button' variant='outline' disabled={mutation.busy} onClick={() => setOpen(false)}>{t('actions.cancel')}</Button>
          <PendingButton form={formId} type='submit' busy={mutation.busy} disabled={enabled && !allowEnable && !mutation.pending}>
            {t(mutation.pending ? 'agentDocker.retry' : 'actions.save')}
          </PendingButton>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DockerWindowField({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <Field><FieldLabel className='flex flex-col items-start gap-2'>{label}{children}</FieldLabel></Field>;
}

function DockerMutationError({ message }: { readonly message: string | undefined }) {
  const { t } = useTranslation();
  return message ? <Alert variant='destructive'><AlertDescription>{t(message)}</AlertDescription></Alert> : null;
}
