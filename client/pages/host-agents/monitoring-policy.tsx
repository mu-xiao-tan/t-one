import { ApiClientError } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { FeedbackForm } from '#components/feedback-form';
import { PendingButton } from '#components/pending-button';
import { StatusBadge } from '#components/status-badge';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Textarea } from '#components/ui/textarea';
import { usePageLeave } from '../../routing/route-leave-boundary.js';
import { ReadFeedback, SignInAgain } from '../inventory/feedback.js';
import type { AgentConnection } from './model.js';
import { monitoringMetricKeys, monitoringMetrics, useMonitoring, type MonitoringMetric, type MonitoringPolicy } from './monitoring-model.js';
import { mutationError, useAgentMutation } from './mutation.js';

interface PolicyFields {
  readonly processNames: string;
  readonly probeUrls: string;
  readonly thresholds: Readonly<Record<MonitoringMetric, string>>;
  readonly notify: boolean;
}

interface ParsedPolicy {
  readonly processNames: string[] | undefined;
  readonly probeUrls: string[] | undefined;
  readonly cpu: number | null | undefined;
  readonly memory: number | null | undefined;
  readonly disk: number | null | undefined;
}

type PolicyInput = Omit<MonitoringPolicy, 'revision'> & { readonly expectedRevision: number };

export function AgentMonitoringPolicy({ serverId, connection }: { readonly serverId: string; readonly connection: AgentConnection }) {
  const { t } = useTranslation();
  const headingId = useId();
  const read = useMonitoring(serverId);
  return (
    <section aria-labelledby={headingId} className='flex min-w-0 flex-col gap-3 border-t pt-4'>
      <h4 id={headingId} className='text-sm font-semibold'>{t('hostAgents.monitoring.policy.title')}</h4>
      {read.error || !read.data ? <ReadFeedback identity={read.path} error={read.error} retry={read.reload} /> : null}
      {read.error && read.data ? <p className='text-sm text-muted-foreground'>{t('listFeedback.refreshFailed')}</p> : null}
      {read.data ? (
        <>
          <div className='flex flex-wrap items-center gap-2 text-sm'>
            <span>{t('hostAgents.monitoring.policy.revision', { revision: read.data.policy.revision })}</span>
            <StatusBadge size='sm' tone={read.data.live?.revision === read.data.policy.revision ? 'success' : 'info'}>
              {t(read.data.live?.revision === read.data.policy.revision ? 'hostAgents.monitoring.policy.applied' : 'hostAgents.monitoring.policy.awaiting')}
            </StatusBadge>
            {connection === 'offline' ? <StatusBadge size='sm' tone='warning'>{t('hostAgents.connection.offline')}</StatusBadge> : null}
          </div>
          <PolicyForm serverId={serverId} policy={read.data.policy} readFailed={Boolean(read.error)} />
        </>
      ) : null}
    </section>
  );
}

function PolicyForm({ serverId, policy, readFailed }: {
  readonly serverId: string;
  readonly policy: MonitoringPolicy;
  readonly readFailed: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<{ readonly fields: PolicyFields; readonly revision: number }>();
  const [originalRevision, setOriginalRevision] = useState('');
  const [attempted, setAttempted] = useState(false);
  const save = useAgentMutation<PolicyInput, MonitoringPolicy>(serverId, 'monitoring');
  const savedFields = policyFields(policy);
  const fields = draft?.fields ?? savedFields;
  const expectedRevision = draft?.revision ?? policy.revision;
  const changed = JSON.stringify(fields) !== JSON.stringify(savedFields);
  const conflict = save.error instanceof ApiClientError && save.error.reason === 'HOST_AGENT_MONITORING_CONFIG_CHANGED' &&
    save.attempt?.input.expectedRevision === expectedRevision;
  const stale = draft !== undefined && expectedRevision !== policy.revision;
  const retry = save.pending ? save.attempt?.input : undefined;
  const restoring = save.pending && !retry;
  const restoredRevision = /^\d+$/u.test(originalRevision) ? Number(originalRevision) : NaN;
  const revisionValid = Number.isSafeInteger(restoredRevision) && restoredRevision >= 0 && restoredRevision <= 2_147_483_647;
  const canSubmit = !readFailed && (Boolean(retry) || (restoring ? revisionValid : changed && !stale && !conflict));
  const leave = usePageLeave(changed || Boolean(retry), save.busy);
  const parsed = policyValues(fields);
  const reason = save.error instanceof ApiClientError ? save.error.reason : undefined;
  const error = reason === 'HOST_AGENT_MONITORING_UNAVAILABLE' ? 'hostAgents.monitoring.policy.unavailable'
    : reason === 'HOST_AGENT_CONFIG_LIMIT' ? 'hostAgents.monitoring.policy.revisionLimit'
      : reason === 'HOST_AGENT_MONITORING_CONFIG_CHANGED' && !conflict && !save.pending ? undefined
        : mutationError(save.error, save.pending, true);

  function change(patch: Partial<PolicyFields>) {
    setDraft({ fields: { ...fields, ...patch }, revision: expectedRevision });
  }

  async function submit() {
    if (!canSubmit) return;
    setAttempted(true);
    const { processNames, probeUrls, cpu, memory, disk } = parsed;
    const input = retry ?? (processNames && probeUrls && cpu !== undefined && memory !== undefined && disk !== undefined ? {
      expectedRevision: restoring ? restoredRevision : expectedRevision,
      processNames, probeUrls, thresholds: { cpu, memory, disk }, notify: fields.notify,
    } : undefined);
    if (input && await save.run(input)) {
      setDraft(undefined);
      setAttempted(false);
      setOriginalRevision('');
    }
  }

  return (
    <FeedbackForm className='flex min-w-0 flex-col gap-3' noValidate onSubmit={submit} submitting={save.busy}
      values={() => fields} savedValues={savedFields}
      error={error ? save.error : undefined}
      errorContent={error ? <><p>{t(error)}</p>{save.error instanceof ApiClientError && save.error.status === 401 ? <SignInAgain /> : null}</> : undefined}
      fieldMessage={(violation) => {
        if (violation.field === 'processNames' || violation.field === 'probeUrls') return t(`hostAgents.monitoring.policy.${violation.field}.invalid`);
        if (violation.field.startsWith('thresholds.')) return t('hostAgents.monitoring.policy.thresholdInvalid');
      }}>
      {leave.dialog}
      <PolicyInputs fields={fields} change={change} disabled={save.busy || Boolean(retry)} invalid={attempted ? parsed : undefined} />
      {restoring ? (
        <RevisionInput value={originalRevision} onChange={setOriginalRevision} disabled={save.busy} />
      ) : null}
      {stale && !save.pending ? <p role='status' className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.policy.changed')}</p> : null}
      <div className='flex flex-wrap gap-2'>
        <PendingButton type='submit' busy={save.busy} disabled={!canSubmit}>
          {t(save.pending ? 'hostAgents.retrySubmission' : 'hostAgents.monitoring.policy.save')}
        </PendingButton>
        {draft && !save.pending && (stale || changed) ? (
          <Button type='button' variant='outline' disabled={save.busy || readFailed || (conflict && expectedRevision === policy.revision)} onClick={() => {
            setDraft(undefined);
            setAttempted(false);
          }}>{t('hostAgents.config.reset')}</Button>
        ) : null}
      </div>
    </FeedbackForm>
  );
}

function PolicyInputs({ fields, change, disabled, invalid }: {
  readonly fields: PolicyFields;
  readonly change: (patch: Partial<PolicyFields>) => void;
  readonly disabled: boolean;
  readonly invalid?: ParsedPolicy;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <FieldGroup className='gap-3'>
      <div className='grid min-w-0 gap-3 md:grid-cols-2'>
        <PolicyListInput name='processNames' value={fields.processNames} onChange={(processNames) => change({ processNames })} disabled={disabled} invalid={!!invalid && !invalid.processNames} />
        <PolicyListInput name='probeUrls' value={fields.probeUrls} onChange={(probeUrls) => change({ probeUrls })} disabled={disabled} invalid={!!invalid && !invalid.probeUrls} />
      </div>
      <FieldSet className='gap-2'>
        <FieldLegend variant='label'>{t('hostAgents.monitoring.policy.thresholds')}</FieldLegend>
        <FieldDescription id={`${id}-thresholds`}>{t('hostAgents.monitoring.policy.thresholdHint')}</FieldDescription>
        <div className='grid min-w-0 gap-3 md:grid-cols-3'>
          {monitoringMetricKeys.map((key) => {
            const bad = !!invalid && invalid[key] === undefined;
            const fieldId = `${id}-${key}`;
            return (
              <Field key={key} data-invalid={bad || undefined}>
                <FieldLabel htmlFor={fieldId}>{t(monitoringMetrics[key])}</FieldLabel>
                <Input id={fieldId} name={`thresholds.${key}`} inputMode='decimal' value={fields.thresholds[key]}
                  onChange={(event) => change({ thresholds: { ...fields.thresholds, [key]: event.currentTarget.value } })} disabled={disabled}
                  aria-invalid={bad} aria-describedby={`${id}-thresholds${bad ? ` ${fieldId}-error` : ''}`} />
                {bad ? <FieldError id={`${fieldId}-error`}>{t('hostAgents.monitoring.policy.thresholdInvalid')}</FieldError> : null}
              </Field>
            );
          })}
        </div>
      </FieldSet>
      <Field orientation='horizontal' className='items-start'>
        <Checkbox id={`${id}-notify`} name='notify' checked={fields.notify} onCheckedChange={(notify) => change({ notify })} disabled={disabled}
          aria-labelledby={`${id}-notify-label`} aria-describedby={`${id}-notify-hint`} />
        <div className='flex min-w-0 flex-col gap-1'>
          <FieldLabel id={`${id}-notify-label`} htmlFor={`${id}-notify`}>{t('hostAgents.monitoring.policy.notify')}</FieldLabel>
          <FieldDescription id={`${id}-notify-hint`}>{t('hostAgents.monitoring.policy.notifyHint')}</FieldDescription>
        </div>
      </Field>
    </FieldGroup>
  );
}

function PolicyListInput({ name, value, onChange, disabled, invalid }: {
  readonly name: 'processNames' | 'probeUrls';
  readonly value: string;
  readonly onChange: (text: string) => void;
  readonly disabled: boolean;
  readonly invalid: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <Field className='min-w-0' data-invalid={invalid || undefined}>
      <FieldLabel htmlFor={id}>{t(`hostAgents.monitoring.policy.${name}.label`)}</FieldLabel>
      <Textarea id={id} name={name} value={value} onChange={(event) => onChange(event.currentTarget.value)} disabled={disabled}
        className='max-h-48' autoComplete='off' spellCheck={false} inputMode={name === 'probeUrls' ? 'url' : undefined}
        aria-invalid={invalid} aria-describedby={`${id}-hint${invalid ? ` ${id}-error` : ''}`} />
      <FieldDescription id={`${id}-hint`}>{t(`hostAgents.monitoring.policy.${name}.hint`)}</FieldDescription>
      {invalid ? <FieldError id={`${id}-error`}>{t(`hostAgents.monitoring.policy.${name}.invalid`)}</FieldError> : null}
    </Field>
  );
}

function RevisionInput({ value, onChange, disabled }: { readonly value: string; readonly onChange: (text: string) => void; readonly disabled: boolean }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <Field>
      <FieldLabel htmlFor={id}>{t('hostAgents.config.originalRevision')}</FieldLabel>
      <Input id={id} inputMode='numeric' maxLength={10} value={value} onChange={(event) => onChange(event.currentTarget.value)} disabled={disabled} aria-describedby={`${id}-hint`} />
      <FieldDescription id={`${id}-hint`}>{t('hostAgents.errors.original')}</FieldDescription>
    </Field>
  );
}

function policyFields(policy: MonitoringPolicy): PolicyFields {
  return {
    processNames: policy.processNames.join('\n'),
    probeUrls: policy.probeUrls.join('\n'),
    thresholds: { cpu: policy.thresholds.cpu?.toString() ?? '', memory: policy.thresholds.memory?.toString() ?? '', disk: policy.thresholds.disk?.toString() ?? '' },
    notify: policy.notify,
  };
}

function policyValues(fields: PolicyFields): ParsedPolicy {
  const processNames = lines(fields.processNames);
  const probeUrls = lines(fields.probeUrls);
  const utf8 = new TextEncoder();
  const validNames = processNames.length <= 16 && new Set(processNames).size === processNames.length &&
    processNames.every((name) => !/[\p{Cc}]/u.test(name) && utf8.encode(name).length <= 64);
  const validUrls = probeUrls.length <= 4 && new Set(probeUrls).size === probeUrls.length && probeUrls.every(validProbe);
  return {
    processNames: validNames ? processNames : undefined,
    probeUrls: validUrls ? probeUrls : undefined,
    cpu: threshold(fields.thresholds.cpu),
    memory: threshold(fields.thresholds.memory),
    disk: threshold(fields.thresholds.disk),
  };
}

function lines(value: string) {
  return value.split('\n').map((line) => line.trim()).filter((line) => line.length > 0);
}

function threshold(value: string) {
  const text = value.trim();
  if (!text) return null;
  const amount = Number(text.replace(',', '.'));
  return /^\d*(?:[.,]\d*)?$/u.test(text) && Number.isFinite(amount) && amount >= 0 && amount <= 100 ? amount : undefined;
}

function validProbe(value: string) {
  if (value.length > 240 || !value.startsWith('https://') || /[\s\\?#]/u.test(value) || value.slice(8).split('/')[0].includes('@')) return false;
  try {
    const { hostname, port } = new URL(value);
    // Public reachability and the resolved destination are enforced by the server and Agent.
    return !port && /^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z](?:[a-z\d-]{0,61}[a-z\d])?$/iu.test(hostname) &&
      !/\.(?:local|localhost|internal|test|invalid|example|onion|arpa)$/iu.test(hostname);
  } catch {
    return false;
  }
}
