import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
  ApiClientError,
  PendingSubmissionError,
  useApiClient,
  useSubmission,
} from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { Upload } from 'lucide-react';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';

import { PendingButton } from '#components/pending-button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '#components/ui/card';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '#components/ui/field';
import { Input } from '#components/ui/input';
import { announceDataChange } from '#hooks/use-data-changes';
import { basicDataMaxBytes } from '../../../../shared/data-backup.js';
import { SettingsError } from '../shared.js';

const maxMiB = basicDataMaxBytes / (1024 * 1024);
const importPath = 'dataBackup/import';

type ImportResult = { count: number; reminderPolicyImported: boolean };
type FileProblem = 'invalid' | 'tooLarge' | 'unreadable';
type SelectedFile = { readonly file: File } & (
  | { readonly kind: 'reading' }
  | { readonly kind: 'ready'; readonly digest: string }
  | { readonly kind: 'invalid'; readonly problem: FileProblem }
);

async function fingerprint(file: File): Promise<string> {
  // Keep the retry snapshot small and stable even when the same file is reselected after reload.
  const reader = file.stream().getReader();
  const hash = sha256.create();
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return bytesToHex(hash.digest());
      hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
}

function importProblem(error: unknown, pending: boolean) {
  if (error instanceof PendingSubmissionError) return 'restore';
  if (error instanceof ApiClientError) {
    switch (error.reason) {
      case 'BODY_TOO_LARGE':
        return 'tooLarge';
      case 'DATA_BACKUP_LIMIT':
        return 'limit';
      case 'DATA_BACKUP_REFERENCE':
        return 'references';
      case 'DATA_BACKUP_CONFLICT':
        return 'conflict';
      case 'REMINDER_POLICY_CHANGED':
        return 'reminderConflict';
      case 'DATA_BACKUP_REMINDERS_ACTIVE':
        return 'remindersActive';
      case 'INVALID_INVENTORY_FIELD':
        return 'invalidRecord';
      case 'INVALID_INPUT':
      case 'INVALID_ARGUMENT':
      case 'INVALID_JSON':
        return 'invalid';
      case 'OPERATION_EXPIRED':
        return 'expired';
      case 'OPERATION_CONFLICT':
        return 'restore';
    }
    if (error.status === 413) return 'tooLarge';
    if (error.status === 400) return 'invalid';
  }
  return pending ? 'uncertain' : 'failed';
}

export function ImportCard({
  userId,
}: {
  readonly userId: string;
}): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const submission = useSubmission({ scope: `${userId}:${importPath}` });
  const activeRef = useRef<AbortController | null>(null);
  const id = useId();
  const [selected, setSelected] = useState<SelectedFile>();
  const [error, setError] = useState<unknown>();
  const [result, setResult] = useState<ImportResult>();
  useEffect(
    () => () => {
      const request = activeRef.current;
      activeRef.current = null;
      request?.abort();
    },
    [],
  );

  function select(file: File | undefined): void {
    setError(undefined);
    setResult(undefined);
    if (!file) {
      setSelected(undefined);
      return;
    }
    if (file.size === 0 || file.size > basicDataMaxBytes) {
      setSelected({
        file,
        kind: 'invalid',
        problem: file.size === 0 ? 'invalid' : 'tooLarge',
      });
      return;
    }
    const reading: SelectedFile = { file, kind: 'reading' };
    setSelected(reading);
    void fingerprint(file).then(
      (digest) => {
        setSelected((current) =>
          current === reading ? { file, kind: 'ready', digest } : current,
        );
      },
      () => {
        setSelected((current) =>
          current === reading
            ? { file, kind: 'invalid', problem: 'unreadable' }
            : current,
        );
      },
    );
  }

  async function upload(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (activeRef.current || selected?.kind !== 'ready') return;
    const form = event.currentTarget;
    const { digest, file } = selected;
    const controller = new AbortController();
    activeRef.current = controller;
    setError(undefined);
    setResult(undefined);
    try {
      const imported = await submission.run(digest, async (key, signal) => {
        const abort = () => controller.abort();
        signal.addEventListener('abort', abort, { once: true });
        try {
          const response = await api.request<{ data: ImportResult }>({
            path: importPath,
            method: 'POST',
            body: file,
            headers: {
              'Content-Type': 'application/json',
              'Idempotency-Key': key,
            },
            signal: controller.signal,
          });
          const total = response?.data?.count;
          if (
            typeof total !== 'number' ||
            !Number.isSafeInteger(total) ||
            total < 0 ||
            typeof response.data.reminderPolicyImported !== 'boolean'
          ) {
            throw new Error('Invalid import result');
          }
          return response.data;
        } finally {
          signal.removeEventListener('abort', abort);
        }
      });
      if (imported === undefined || activeRef.current !== controller) return;
      if (imported.count > 0) announceDataChange({ scopes: ['inventory'] });
      form.reset();
      setSelected(undefined);
      setResult(imported);
    } catch (failure) {
      if (activeRef.current === controller) setError(failure);
    } finally {
      activeRef.current = null;
    }
  }

  const status = error instanceof ApiClientError ? error.status : undefined;
  const accessError = status === 401 || status === 403;
  const problem =
    selected?.kind === 'invalid'
      ? selected.problem
      : error && !accessError
        ? importProblem(error, submission.pending)
        : undefined;
  const guidance =
    !problem && !accessError && !submission.submitting && submission.pending;
  const invalidFile =
    selected?.kind === 'invalid' ||
    problem === 'invalid' ||
    problem === 'invalidRecord' ||
    problem === 'tooLarge' ||
    problem === 'limit' ||
    problem === 'references';

  return (
    <Card className='min-w-0'>
      <CardHeader>
        <CardTitle role='heading' aria-level={2}>
          {t('dataBackup.import.title')}
        </CardTitle>
        <CardDescription>{t('dataBackup.import.description')}</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <form onSubmit={(event) => void upload(event)}>
          <FieldGroup className='gap-4'>
            <Field data-invalid={invalidFile || undefined}>
              <FieldLabel htmlFor={id}>
                {t('dataBackup.import.file')}
              </FieldLabel>
              <Input
                id={id}
                type='file'
                className='h-11 file:h-8 md:h-8 md:file:h-6'
                accept='.json,application/json'
                aria-invalid={invalidFile || undefined}
                aria-describedby={
                  problem ? `${id}-hint ${id}-problem` : `${id}-hint`
                }
                disabled={submission.submitting || accessError}
                onChange={(event) => select(event.target.files?.[0])}
              />
              <FieldDescription id={`${id}-hint`}>
                {t('dataBackup.import.hint', { maxMiB })}
              </FieldDescription>
              {problem ? (
                <FieldError id={`${id}-problem`}>
                  {t(`dataBackup.import.${problem}`, { maxMiB })}
                </FieldError>
              ) : null}
            </Field>
            {guidance ? (
              <p role='status' className='text-muted-foreground'>
                {t('dataBackup.import.restore')}
              </p>
            ) : null}
            {accessError ? <SettingsError error={error} /> : null}
            <div>
              <PendingButton
                type='submit'
                className='h-11 md:h-8'
                busy={submission.submitting}
                disabled={selected?.kind !== 'ready' || accessError}
                pendingLabel={t('dataBackup.import.pending')}
              >
                <Upload data-icon='inline-start' aria-hidden='true' />
                {t('dataBackup.import.action')}
              </PendingButton>
            </div>
          </FieldGroup>
        </form>
        <p role='status' className='empty:sr-only'>
          {result &&
            (result.count > 0
              ? t('dataBackup.import.success', { count: result.count })
              : !result.reminderPolicyImported && t('dataBackup.import.empty'))}
          {result?.reminderPolicyImported ? (
            <span className='block'>
              {t('dataBackup.import.reminderImported')}
            </span>
          ) : null}
        </p>
      </CardContent>
    </Card>
  );
}
