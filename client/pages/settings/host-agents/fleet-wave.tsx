import { useApiClient, useClientApplication, useSubmission } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { PendingButton } from '#components/pending-button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#components/ui/card';
import { Field, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { announceDataChange } from '#hooks/use-data-changes';
import { agentUpdateChannel } from '../../../../shared/host-agent-update.js';
import { usePageLeave } from '../../../routing/route-leave-boundary.js';
import { hostAgentApi, hostAgentPath, type WithData } from '../../host-agents/model.js';
import { ConfirmAction, SettingsError } from '../shared.js';

const path = 'hostAgents/fleetWave';
type Member = { readonly serverId: string; readonly bindingId: string };
type Candidate = Member & { readonly name: string | null; readonly status: 'eligible' | 'manual' | 'channel' | 'noPermission' };
type InputData = { readonly version: string; readonly members: readonly Member[] };
type Wave = { readonly waveId: string; readonly serverIds: readonly string[] };

export function FleetWave({ active }: { readonly active: boolean }) {
  const { t } = useTranslation();
  const { session } = useAuthentication();
  const { runtime } = useClientApplication();
  const api = useApiClient();
  const inputId = useId();
  const [version, setVersion] = useState('');
  const [snapshot, setSnapshot] = useState<{ version: string; rows: readonly Candidate[] }>();
  const [error, setError] = useState<unknown>();
  const [applied, setApplied] = useState<Wave>();
  const [loading, setLoading] = useState(false);
  const submission = useSubmission({ scope: `${runtime.basename}:${session?.user.id}:${path}` });
  const channel = agentUpdateChannel(version.trim());
  const eligible = snapshot?.rows.filter((row) => row.status === 'eligible') ?? [];
  const valid = eligible.length > 0 && eligible.length <= 1_000;
  usePageLeave(Boolean(snapshot || version), submission.submitting || loading);

  async function preview() {
    if (!channel || loading) return;
    setLoading(true);
    setError(undefined);
    try {
      const result = await api.request<WithData<readonly Candidate[]>>({ path: `${path}?${new URLSearchParams({ channel })}` });
      if (result) setSnapshot({ version: version.trim(), rows: result.data });
    } catch (failure) {
      setError(failure);
    } finally {
      setLoading(false);
    }
  }

  async function send() {
    if (!snapshot || !valid) return;
    setError(undefined);
    try {
      const input: InputData = { version: snapshot.version, members: eligible.map(({ serverId, bindingId }) => ({ serverId, bindingId })) };
      const response = await submission.run(input, (key, signal, input) => api.request<WithData<Wave>>({
        path, method: 'POST', json: input, signal, headers: { 'Idempotency-Key': key },
      }));
      if (response) {
        setApplied(response.data);
        setVersion('');
        setSnapshot(undefined);
        announceDataChange({ scopes: [hostAgentApi, ...response.data.serverIds.map(hostAgentPath)] });
      }
    } catch (failure) {
      setError(failure);
    }
  }

  return <Card>
    <CardHeader><CardTitle>{t('hostAgents.fleet.title')}</CardTitle><CardDescription>{t('hostAgents.fleet.hint')}</CardDescription></CardHeader>
    <CardContent className='space-y-3'>
      {applied ? <p role='status' className='text-sm'>{t('hostAgents.wave.accepted', { count: applied.serverIds.length, id: applied.waveId })}</p> : null}
      <form className='flex flex-wrap items-end gap-3' onSubmit={(event) => { event.preventDefault(); void preview(); }}>
        <Field className='sm:max-w-xs'>
          <FieldLabel htmlFor={inputId}>{t('hostAgents.fleet.version')}</FieldLabel>
          <Input id={inputId} value={version} maxLength={64} disabled={loading || Boolean(snapshot)} onChange={(event) => setVersion(event.currentTarget.value)} />
        </Field>
        <PendingButton type='submit' busy={loading} disabled={!channel || Boolean(snapshot)}>{t('hostAgents.fleet.preview')}</PendingButton>
      </form>
      {!snapshot && error ? <SettingsError error={error} /> : null}
      <ConfirmAction open={active && Boolean(snapshot)} title={t('hostAgents.fleet.confirm', { version: snapshot?.version })}
        description={<span>{t('hostAgents.fleet.counts', { eligible: eligible.length, skipped: (snapshot?.rows.length ?? 0) - eligible.length })}</span>}
        confirmLabel={t(submission.pending ? 'hostAgents.retrySubmission' : 'hostAgents.fleet.send')}
        disabled={!valid} busy={submission.submitting} onCancel={() => { setSnapshot(undefined); setError(undefined); }} onConfirm={() => void send()}
        error={<>{error ? <SettingsError error={error} inline /> : null}
          {eligible.length > 1_000 ? <p>{t('hostAgents.fleet.tooMany')}</p> : null}
          {snapshot?.rows.length ? <ul className='max-h-52 divide-y overflow-y-auto text-left text-sm'>
            {snapshot.rows.map((row) => <li key={row.serverId} className='flex flex-wrap justify-between gap-x-4 py-2'>
              <span className='min-w-0 wrap-anywhere'>{row.name ?? row.serverId}</span><span>{t(`hostAgents.fleet.status.${row.status}`)}</span>
            </li>)}
          </ul> : null}</>} />
      {!snapshot && submission.pending ? <p className='text-sm text-muted-foreground'>{t('hostAgents.errors.original')}</p> : null}
    </CardContent>
  </Card>;
}
