import {
  ApiClientError,
  PendingSubmissionError,
  useApiClient,
  useNavigationGuard,
  useSubmission,
} from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import type { UseCanResult } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useRef, useState, type ReactNode } from 'react';
import { FeedbackForm, type FeedbackFormProps } from '#components/feedback-form';
import { FORM_SUBMIT_EVENT } from '#components/discard-guard';
import { Loading } from '#components/loading';
import { PendingButton } from '#components/pending-button';
import { RouteDialog } from '#components/route-dialog';
import { useRouteOverlay } from '#components/use-route-overlay';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';

export function AccessFeedback({ access }: { readonly access: UseCanResult }) {
  const { t } = useTranslation();
  if (access.isPending) return <Loading className='min-h-24' />;
  return (
    <Alert variant='destructive'>
      <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
        {t(access.error ? 'inventory.errors.permissionCheck' : 'inventory.errors.forbidden')}
        {access.error ? <Button size='sm' variant='outline' onClick={access.retry}>{t('status.retry')}</Button> : null}
      </AlertDescription>
    </Alert>
  );
}

export function SignInAgain() {
  const { t } = useTranslation();
  const { refresh } = useAuthentication();
  return <Button type='button' size='sm' variant='outline' onClick={() => void refresh()}>{t('settings.signInAgain')}</Button>;
}

export function ReadFeedback({ error, retry, identity }: { readonly error?: unknown; readonly retry: () => void; readonly identity?: string }) {
  const { t } = useTranslation();
  if (!error) return <Loading className='min-h-24' identity={identity} />;
  const status = error instanceof ApiClientError ? error.status : 0;
  const message = status === 401 ? 'listFeedback.unauthenticated' : status === 403 ? 'inventory.errors.forbidden'
    : status === 404 ? 'inventory.errors.notFound' : 'inventory.errors.loadFailed';
  return (
    <Alert variant='destructive'>
      <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
        {t(message)}
        {status === 401 ? <SignInAgain /> : status === 403 || status === 404 ? null :
          <Button size='sm' variant='outline' onClick={retry}>{t('status.retry')}</Button>}
      </AlertDescription>
    </Alert>
  );
}

export function OverlayCancel({ disabled = false }: { readonly disabled?: boolean }) {
  const { t } = useTranslation();
  const { close, isClosing } = useRouteOverlay();
  return <Button type='button' variant='outline' disabled={disabled || isClosing} onClick={() => void close()}>{t('settings.cancel')}</Button>;
}

export interface InventoryMutation {
  readonly error: unknown;
  readonly busy: boolean;
  readonly pending: boolean;
  readonly lockedInput: boolean;
  readonly beforeClose: () => boolean;
  readonly run: <Result, Input>(snapshot: Input, validate?: () => boolean | Promise<boolean>) => Promise<Result | undefined>;
}

export function useInventoryMutation(scope: string, path: string, method: 'PATCH' | 'POST' = 'POST'): InventoryMutation {
  const { session } = useAuthentication();
  const api = useApiClient();
  const submission = useSubmission({ scope: `${session?.user.id}:${scope}` });
  const [error, setError] = useState<unknown>();
  const [attempted, setAttempted] = useState(false);
  const busy = useRef(false);
  const beforeClose = () => !busy.current;
  useNavigationGuard(beforeClose);

  async function run<Result, Input>(snapshot: Input, validate?: () => boolean | Promise<boolean>) {
    if (busy.current || !session) return;
    busy.current = true;
    setError(undefined);
    try {
      return await submission.run(snapshot, async (key, signal, json) => {
        if (validate && !await validate()) return;
        setAttempted(true);
        return api.request<Result, Input>({ path, method, json, signal, headers: { 'Idempotency-Key': key } });
      });
    } catch (failure) {
      setError(failure);
      return undefined;
    } finally {
      busy.current = false;
    }
  }

  return {
    error, run, beforeClose,
    busy: submission.submitting,
    pending: submission.pending,
    lockedInput: attempted && submission.pending,
  };
}

function useMutationError(mutation: InventoryMutation, errorContent?: ReactNode): ReactNode {
  const { t } = useTranslation();
  const { error, pending } = mutation;
  if (!error) return null;
  if (errorContent != null) return errorContent;
  if (error instanceof PendingSubmissionError) return t('inventory.errors.originalInput');
  if (error instanceof ApiClientError) {
    if (error.reason === 'OPERATION_EXPIRED') return t('inventory.errors.expired');
    if (error.status === 401) return <div className='flex flex-wrap items-center gap-2'>{t('listFeedback.unauthenticated')} <SignInAgain /></div>;
    if (error.status === 403) return t('inventory.errors.forbidden');
    if (error.status === 404) return t('inventory.errors.notFound');
    if (error.status === 400) return t('inventory.errors.invalid');
    if (error.status === 409) return t('inventory.errors.conflict');
  }
  return pending ? t('inventory.errors.uncertain') : null;
}

interface OperationDialogProps {
  readonly title: string;
  readonly description?: ReactNode;
  readonly action?: string;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  readonly mutation: InventoryMutation;
  readonly errorContent?: ReactNode;
  readonly form: Pick<FeedbackFormProps, 'values' | 'savedValues' | 'validationErrors' | 'fieldMessage' | 'feedback'>;
  readonly onSave: () => Promise<boolean>;
  readonly className?: string;
  readonly children: ReactNode;
}

export function OperationDialog({ title, description, action, destructive, disabled, mutation, errorContent, form, onSave, className, children }: OperationDialogProps) {
  const { t } = useTranslation();
  const formId = useId();
  return (
    <RouteDialog title={title} description={description} beforeClose={mutation.beforeClose} className={className} footer={
      <>
        <OverlayCancel disabled={mutation.busy} />
        <PendingButton type='submit' form={formId} variant={destructive ? 'destructive' : 'default'} disabled={disabled} busy={mutation.busy} pendingLabel={t('settings.saving')}>
          {action ?? t('settings.save')}
        </PendingButton>
      </>
    }>
      <OperationForm {...form} formId={formId} mutation={mutation} errorContent={errorContent} onSave={onSave}>
        {children}
      </OperationForm>
    </RouteDialog>
  );
}

function OperationForm({ formId, mutation, errorContent, onSave, children, ...form }: OperationDialogProps['form'] & Pick<OperationDialogProps, 'mutation' | 'errorContent' | 'onSave' | 'children'> & { readonly formId: string }) {
  const { t } = useTranslation();
  const { close } = useRouteOverlay();
  const message = useMutationError(mutation, errorContent);
  return (
    <FeedbackForm {...form} noValidate id={formId} className='flex flex-col gap-4' submitting={mutation.busy} error={mutation.error} errorContent={message} onSubmit={async (event) => {
      const element = event.currentTarget;
      if (await onSave()) {
        await close();
      } else {
        // A rejected save must stop suppressing the discard question before the error can be acted on.
        element.dispatchEvent(new CustomEvent(FORM_SUBMIT_EVENT, { bubbles: true, detail: { phase: 'end' } }));
      }
    }}>
      {mutation.pending && !mutation.error ? <Alert><AlertDescription>{t('inventory.errors.restore')}</AlertDescription></Alert> : null}
      {children}
    </FeedbackForm>
  );
}
