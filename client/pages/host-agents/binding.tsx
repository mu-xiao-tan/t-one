import { copyText, useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useRef, useState } from 'react';
import { useHref } from 'react-router';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Field, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { announceDataChange } from '#hooks/use-data-changes';
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { ConfirmAction } from '../settings/shared.js';
import { hostAgentPath, runningBinding, type AgentInvitation, type HostAgent, type WithData } from './model.js';
import { mutationError, useAgentMutation } from './mutation.js';
import { AgentStamp } from './status.js';

export function AgentBinding({ agent }: { readonly agent: HostAgent }) {
  const { t } = useTranslation();
  const api = useApiClient();
  const [invitation, setInvitation] = useState<AgentInvitation>();
  const [issueError, setIssueError] = useState<string>();
  const [issuing, setIssuing] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  const issuingRef = useRef(false);
  const revoke = useAgentMutation<Record<string, never>>(agent.serverId, 'revoke');
  const bound = runningBinding(agent);
  const canRevoke = bound || agent.inviteExpiresAt !== null || revoke.pending;
  const revokeError = mutationError(revoke.error, revoke.pending);
  const token = !bound && invitation?.expiresAt === agent.inviteExpiresAt ? invitation : undefined;
  usePageLeave(false, issuing || revoke.busy);

  async function issue() {
    if (issuingRef.current || revoke.busy) return;
    issuingRef.current = true;
    setIssuing(true);
    setInvitation(undefined);
    setIssueError(undefined);
    const path = hostAgentPath(agent.serverId);
    try {
      const { data } = await api.request<WithData<AgentInvitation>>({ path: `${path}/invite`, method: 'POST', json: {}, signal: AbortSignal.timeout(30_000) });
      setInvitation(data);
      announceDataChange({ scopes: [path], results: { [path]: { data: { ...agent, inviteExpiresAt: data.expiresAt } } } });
    } catch {
      setIssueError('hostAgents.binding.issueFailed');
      announceDataChange({ scopes: [path] });
    } finally {
      issuingRef.current = false;
      setIssuing(false);
    }
  }

  async function confirmRevoke() {
    if (await revoke.run({})) {
      setInvitation(undefined);
      setRevokeOpen(false);
    }
  }

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap gap-2'>
        {!bound ? <PendingButton type='button' size='sm' busy={issuing} disabled={revoke.busy || revoke.pending} onClick={() => void issue()}>
          {t(agent.inviteExpiresAt ? 'hostAgents.binding.replaceInvite' : 'hostAgents.binding.invite')}
        </PendingButton> : null}
        {canRevoke ? <Button type='button' size='sm' variant='outline' disabled={issuing} onClick={() => setRevokeOpen(true)}>{t('hostAgents.binding.revoke')}</Button> : null}
      </div>
      {issueError ? <p role='alert' className='text-sm text-destructive'>{t(issueError)}</p> : null}
      {token ? <InvitationResult invitation={token} onHide={() => setInvitation(undefined)} /> : null}
      <ConfirmAction open={revokeOpen} title={t('hostAgents.binding.revokeTitle')} description={t('hostAgents.binding.revokeHint')}
        confirmLabel={t('hostAgents.binding.revoke')} busy={revoke.busy}
        error={revokeError ? <p role='alert' className='text-sm text-destructive'>{t(revokeError)}</p> : null}
        onCancel={() => setRevokeOpen(false)} onConfirm={() => void confirmRevoke()}
      />
    </div>
  );
}

function InvitationResult({ invitation, onHide }: { readonly invitation: AgentInvitation; readonly onHide: () => void }) {
  const { t } = useTranslation();
  const toast = useToaster();
  const id = useId();
  const base = useHref('/');
  const address = new URL(base, window.location.origin).href;

  async function copy() {
    const copied = await copyText(invitation.token).catch(() => false);
    toast.show({ type: copied ? 'success' : 'error', title: t(copied ? 'hostAgents.binding.copied' : 'hostAgents.binding.copyFailed') });
  }

  return (
    <div className='space-y-3 rounded-md border bg-muted/30 p-3 text-sm'>
      <p>{t('hostAgents.binding.oneTime')}</p>
      <p>{t('hostAgents.binding.inviteExpires')}: <AgentStamp value={invitation.expiresAt} /></p>
      <div className='space-y-1'>
        <p>{t('hostAgents.binding.loginHint')}</p>
        <code className='block wrap-anywhere rounded bg-muted p-2'>t-one-agent login --server {address}</code>
        <p className='text-muted-foreground'>{t('hostAgents.binding.tokenPrompt')}</p>
        {address.startsWith('http:') ? <p className='text-muted-foreground'>{t('hostAgents.binding.httpsRequired')}</p> : null}
      </div>
      <Field>
        <FieldLabel htmlFor={id}>{t('hostAgents.binding.token')}</FieldLabel>
        <Input id={id} type='text' readOnly autoComplete='off' spellCheck={false} value={invitation.token} onFocus={(event) => event.currentTarget.select()} />
      </Field>
      <div className='flex flex-wrap gap-2'>
        <Button type='button' variant='outline' size='sm' onClick={() => void copy()}>{t('hostAgents.binding.copy')}</Button>
        <Button type='button' variant='ghost' size='sm' onClick={onHide}>{t('hostAgents.binding.hide')}</Button>
      </div>
    </div>
  );
}
