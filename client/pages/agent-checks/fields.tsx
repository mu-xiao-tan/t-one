import { useTranslation } from '@nocobase/i18n/client';
import { useId } from 'react';
import { Checkbox } from '#components/ui/checkbox';
import { Field, FieldDescription, FieldGroup, FieldLabel, FieldLegend, FieldSet } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { checkKinds, maxCheckAgents, type Candidate, type CheckKind } from './model.js';
import type { CheckDraft } from './form-values.js';

type Change = (patch: Partial<CheckDraft>) => void;

export function CheckFields({ draft, change, servers }: { readonly draft: CheckDraft; readonly change: Change; readonly servers: readonly Candidate[] }) {
  const { t } = useTranslation();
  const id = useId();
  const kinds = checkKinds.map((value) => ({ value, label: t(`agentChecks.kind.${value}`) }));
  return (
    <FieldGroup className='gap-4'>
      <TextField field='label' label={t('agentChecks.label')} value={draft.label} maxLength={100} onChange={(label) => change({ label })} />
      <Field>
        <FieldLabel htmlFor={`${id}-kind`}>{t('agentChecks.kindTitle')}</FieldLabel>
        <Select<CheckKind> items={kinds} value={draft.kind} onValueChange={(kind) => { if (kind !== null) change({ kind, ...(kind === 'tcp' && { port: draft.port || '443' }) }); }}>
          <SelectTrigger id={`${id}-kind`} className='w-full'><SelectValue /></SelectTrigger>
          <SelectContent>{kinds.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
        </Select>
      </Field>
      <TargetFields draft={draft} change={change} />
      <div className='grid gap-3 sm:grid-cols-2'>
        <TextField field='intervalSeconds' label={t('agentChecks.interval')} value={draft.interval} onChange={(interval) => change({ interval })} range={[draft.kind === 'process' ? 30 : 10, 3600]} />
        <TextField field='timeoutSeconds' label={t('agentChecks.timeout')} value={draft.timeout} onChange={(timeout) => change({ timeout })} range={[1, 10]} />
      </div>
      <Field orientation='horizontal'>
        <Checkbox id={`${id}-enabled`} name='enabled' checked={draft.enabled} onCheckedChange={(enabled) => change({ enabled })} />
        <FieldLabel htmlFor={`${id}-enabled`}>{t('agentChecks.enabled')}</FieldLabel>
      </Field>
      <AgentFields servers={servers} selected={draft.serverIds} onChange={(serverIds) => change({ serverIds })} />
    </FieldGroup>
  );
}

function TargetFields({ draft, change }: { readonly draft: CheckDraft; readonly change: Change }) {
  const { t } = useTranslation();
  const id = useId();
  if (draft.kind === 'process') return <TextField field='target.name' label={t(draft.match ? 'agentChecks.commandName' : 'agentChecks.executable')}
    value={draft.name} maxLength={64} hint={t(draft.match ? 'agentChecks.commandNameHint' : 'agentChecks.processHint')} onChange={(name) => change({ name })} />;
  return <>
    {draft.kind === 'http' ? <Field>
      <FieldLabel htmlFor={`${id}-scheme`}>{t('agentChecks.scheme')}</FieldLabel>
      <Select<'http' | 'https'> items={[{ value: 'https', label: 'HTTPS' }, { value: 'http', label: 'HTTP' }]} value={draft.scheme}
        onValueChange={(scheme) => { if (scheme !== null) change({ scheme, ...(draft.port === (draft.scheme === 'https' ? '443' : '80') && { port: scheme === 'https' ? '443' : '80' }) }); }}>
        <SelectTrigger id={`${id}-scheme`} className='w-full'><SelectValue /></SelectTrigger>
        <SelectContent><SelectItem value='https'>HTTPS</SelectItem><SelectItem value='http'>HTTP</SelectItem></SelectContent>
      </Select>
    </Field> : null}
    <div className='grid gap-3 sm:grid-cols-[minmax(0,1fr)_8rem]'>
      <TextField field='target.host' label={t('agentChecks.host')} value={draft.host} onChange={(host) => change({ host })}
        hint={t('agentChecks.hostHint')} maxLength={253} />
      <TextField field='target.port' label={t('agentChecks.port')} value={draft.port} onChange={(port) => change({ port })} range={[1, 65_535]} />
    </div>
    {draft.kind === 'http' ? <>
      <TextField field='target.path' label={t('agentChecks.path')} value={draft.path} onChange={(path) => change({ path })}
        hint={t('agentChecks.pathHint')} maxLength={240} />
      <div className='grid gap-3 sm:grid-cols-2'>
        <TextField field='target.statusMin' label={t('agentChecks.statusMin')} value={draft.statusMin} onChange={(statusMin) => change({ statusMin })} range={[100, 599]} />
        <TextField field='target.statusMax' label={t('agentChecks.statusMax')} value={draft.statusMax} onChange={(statusMax) => change({ statusMax })} range={[100, 599]} />
      </div>
    </> : null}
  </>;
}

function AgentFields({ servers, selected, onChange }: { readonly servers: readonly Candidate[]; readonly selected: readonly string[]; readonly onChange: (ids: string[]) => void }) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <FieldSet className='gap-2' data-field-path='serverIds'>
      <FieldLegend variant='label'>{t('agentChecks.agents')}</FieldLegend>
      <FieldDescription>{t('agentChecks.agentsHint', { count: selected.length, maximum: maxCheckAgents })}</FieldDescription>
      {servers.length ? <div className='max-h-52 space-y-1 overflow-y-auto rounded-md border p-2'>
        {servers.map((server) => {
          const checked = selected.includes(server.id);
          const box = `${id}-${server.id}`;
          return <Field orientation='horizontal' key={server.id} className='min-h-10 items-center gap-2 px-1'>
            <Checkbox id={box} checked={checked} disabled={!checked && selected.length >= maxCheckAgents}
              onCheckedChange={(value) => onChange(value ? [...selected, server.id].sort() : selected.filter((item) => item !== server.id))} />
            <FieldLabel className='min-w-0 wrap-anywhere' htmlFor={box}>{server.name || server.id}</FieldLabel>
          </Field>;
        })}
      </div> : <p className='text-sm text-muted-foreground'>{t('agentChecks.noTargets')}</p>}
    </FieldSet>
  );
}

function TextField({ field, label, value, maxLength, range, hint, onChange }: {
  readonly field: string; readonly label: string; readonly value: string; readonly maxLength?: number;
  readonly range?: readonly [number, number]; readonly hint?: string; readonly onChange: (value: string) => void;
}) {
  const id = useId();
  return <Field>
    <FieldLabel htmlFor={id}>{label}</FieldLabel>
    <Input id={id} name={field} type={range ? 'number' : 'text'} inputMode={range ? 'numeric' : undefined} step={range ? 1 : undefined}
      min={range?.[0]} max={range?.[1]} maxLength={maxLength} value={value} required aria-describedby={hint ? `${id}-hint` : undefined}
      onChange={(event) => onChange(event.currentTarget.value)} />
    {hint ? <FieldDescription id={`${id}-hint`}>{hint}</FieldDescription> : null}
  </Field>;
}
