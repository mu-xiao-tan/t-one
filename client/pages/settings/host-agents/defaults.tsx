import { useApiClient, useClientApplication, useSubmission } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#components/ui/card';
import { Field, FieldDescription, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { announceDataChange } from '#hooks/use-data-changes';
import { useListData } from '#hooks/use-list-data';
import { checkRetentionSchema, retentionDay, retentionHour, retentionSchema, type RetentionTier } from '../../../../shared/monitoring-retention.js';
import { usePageLeave } from '../../../routing/route-leave-boundary.js';
import { hostAgentApi, type WithData } from '../../host-agents/model.js';
import { SettingsError, SettingsLoading } from '../shared.js';

type Defaults = { readonly revision: number; readonly heartbeatSeconds: number | null; readonly hostRetention: RetentionTier[]; readonly checkRetention: RetentionTier[] };
type Draft = { readonly heartbeat: string; readonly hostRetention: RetentionTier[]; readonly checkRetention: RetentionTier[] };
const path = 'hostAgents/defaults';

export function AgentDefaults() {
  const { t } = useTranslation();
  const read = useListData<WithData<Defaults>>(path, { scopes: [path] });
  return <Card>
    <CardHeader><CardTitle><h2>{t('hostAgents.defaults.title')}</h2></CardTitle><CardDescription>{t('hostAgents.defaults.hint')}</CardDescription></CardHeader>
    <CardContent>
      {read.error ? <SettingsError error={read.error} retry={read.reload} /> : read.data ? <DefaultsForm saved={read.data.data} /> : <SettingsLoading />}
    </CardContent>
  </Card>;
}

function DefaultsForm({ saved }: { readonly saved: Defaults }) {
  const { t } = useTranslation();
  const { runtime } = useClientApplication();
  const { session } = useAuthentication();
  const api = useApiClient();
  const [draft, setDraft] = useState<{ version: number; values: Draft }>();
  const [attempt, setAttempt] = useState<(Omit<Defaults, 'revision'> & { expectedRevision: number })>();
  const [problem, setProblem] = useState<unknown>();
  const [success, setSuccess] = useState(false);
  const id = useId();
  const submission = useSubmission({ scope: `${runtime.basename}:${session?.user.id}:${path}` });
  const fromServer = { heartbeat: saved.heartbeatSeconds?.toString() ?? '', hostRetention: saved.hostRetention, checkRetention: saved.checkRetention };
  const values = draft?.values ?? fromServer;
  const dirty = JSON.stringify(values) !== JSON.stringify(fromServer);
  const stale = draft !== undefined && draft.version !== saved.revision;
  const heartbeat = values.heartbeat === '' ? null : Number(values.heartbeat);
  const host = retentionSchema.safeParse(values.hostRetention);
  const check = checkRetentionSchema.safeParse(values.checkRetention);
  const valid = host.success && check.success && (heartbeat === null || (/^\d+$/u.test(values.heartbeat) && heartbeat >= 5 && heartbeat <= 3_600));
  const retry = submission.pending && attempt;
  usePageLeave(dirty || Boolean(retry), submission.submitting);
  function update(patch: Partial<Draft>) {
    setSuccess(false);
    setDraft({ version: draft?.version ?? saved.revision, values: { ...values, ...patch } });
  }
  async function save() {
    if (!retry && (!valid || stale || !dirty)) return;
    const input = retry || { heartbeatSeconds: heartbeat, hostRetention: values.hostRetention, checkRetention: values.checkRetention, expectedRevision: draft?.version ?? saved.revision };
    setProblem(undefined);
    try {
      const response = await submission.run(input, (key, signal, json) => {
        setAttempt(json);
        return api.request<WithData<Defaults>>({ path, method: 'PUT', headers: { 'Idempotency-Key': key }, signal, json });
      });
      if (response) {
        setDraft(undefined);
        setSuccess(true);
        announceDataChange({ scopes: [path, hostAgentApi] });
      }
    } catch (error) { setProblem(error); }
  }
  const busy = submission.submitting || Boolean(retry);
  return <form className='space-y-4' onSubmit={(event) => { event.preventDefault(); void save(); }}>
    <Field>
      <FieldLabel htmlFor={id}>{t('hostAgents.defaults.heartbeat')}</FieldLabel>
      <Input id={id} inputMode='numeric' className='sm:max-w-xs' value={values.heartbeat} onChange={(event) => update({ heartbeat: event.currentTarget.value })} disabled={busy} />
      <FieldDescription>{t('hostAgents.defaults.heartbeatHint')}</FieldDescription>
    </Field>
    <TierEditor title={t('hostAgents.defaults.host')} tiers={values.hostRetention} disabled={busy} change={(hostRetention) => update({ hostRetention })} />
    <TierEditor title={t('hostAgents.defaults.checks')} firstMin={10} tiers={values.checkRetention} disabled={busy} change={(checkRetention) => update({ checkRetention })} />
    {!valid ? <p role='alert' className='text-sm text-destructive'>{t('hostAgents.defaults.invalid')}</p> : null}
    {stale ? <p role='status' className='text-sm'>{t('hostAgents.config.changed')}</p> : null}
    {problem ? <SettingsError error={problem} /> : null}
    {success ? <p role='status' className='text-sm'>{t('hostAgents.defaults.saved')}</p> : null}
    <div className='flex flex-wrap gap-2'>
      <PendingButton type='submit' busy={submission.submitting} disabled={!retry && (!valid || stale || !dirty)}>{t(retry ? 'hostAgents.retrySubmission' : 'hostAgents.defaults.save')}</PendingButton>
      {draft && !busy ? <Button type='button' variant='outline' onClick={() => { setDraft(undefined); setProblem(undefined); }}>{t('hostAgents.config.reset')}</Button> : null}
    </div>
  </form>;
}

function TierEditor({ title, tiers, change, disabled, firstMin = 5 }: { readonly title: string; readonly tiers: readonly RetentionTier[];
  readonly change: (tiers: RetentionTier[]) => void; readonly disabled: boolean; readonly firstMin?: number }) {
  const { t } = useTranslation();
  const prefixId = useId();
  return <fieldset className='space-y-2 rounded-md border p-3' disabled={disabled}>
    <legend className='px-1 text-sm font-semibold'>{title}</legend>
    {tiers.map((tier, i) => {
      const ageUnit = i === 0 ? retentionHour : retentionDay;
      // 档位是有序的表单槽；删除后后续档位按当前位置重新编号。
      // eslint-disable-next-line @eslint-react/no-array-index-key
      return <div key={i} className='grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end'>
        <Field>
          <FieldLabel htmlFor={`${prefixId}-${i}-age`}>{t(i === 0 ? 'hostAgents.defaults.hours' : 'hostAgents.defaults.days', { tier: i + 1 })}</FieldLabel>
          <Input id={`${prefixId}-${i}-age`} type='number' min='1' max={i === 0 ? 24 : 365} value={tier.maxAgeSeconds / ageUnit || ''}
            onChange={(event) => change(tiers.map((item, index) => index === i ? { ...item, maxAgeSeconds: Number(event.currentTarget.value) * ageUnit } : item))} />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${prefixId}-${i}-bucket`}>{t('hostAgents.defaults.bucket', { tier: i + 1 })}</FieldLabel>
          <Input id={`${prefixId}-${i}-bucket`} type='number' min={i === 0 ? firstMin : 60} max={i === 0 ? 60 : retentionDay} value={tier.bucketSeconds || ''}
            onChange={(event) => change(tiers.map((item, index) => index === i ? { ...item, bucketSeconds: Number(event.currentTarget.value) } : item))} />
        </Field>
        <Button type='button' variant='outline' disabled={i === 0 || tiers.length <= 2} onClick={() => change(tiers.filter((_, index) => index !== i))}>
          {t('hostAgents.defaults.removeTier', { tier: i + 1 })}
        </Button>
      </div>;
    })}
    <Button type='button' variant='outline' disabled={tiers.length >= 8} onClick={() => {
      const last = tiers.at(-1);
      if (last) change([...tiers, { maxAgeSeconds: Math.min(365 * retentionDay, last.maxAgeSeconds + retentionDay), bucketSeconds: last.bucketSeconds }]);
    }}>{t('hostAgents.defaults.addTier')}</Button>
  </fieldset>;
}
