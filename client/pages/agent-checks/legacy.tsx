import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { Button } from '#components/ui/button';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { BoundServerSelect } from '../host-agents/workspace.js';
import { ReadFeedback } from '../inventory/feedback.js';
import { legacyOptionLabel } from './form-values.js';
import { checkApi, useCheckRead, type Candidate, type LegacyCheck, type WithData } from './model.js';

export function LegacyTargets({ servers, onChoose }: { readonly servers: readonly Candidate[]; readonly onChoose: (check: LegacyCheck, serverId: string) => void }) {
  const { t } = useTranslation();
  const [server, setServer] = useState<string>();
  const selected = servers.find(({ id }) => id === server) ?? servers[0];
  const [chosen, setChosen] = useState<{ serverId: string; item: string }>();
  const itemId = useId();
  const serverId = selected?.id;
  const path = `${checkApi}/targets/${encodeURIComponent(serverId ?? '')}/legacy`;
  const read = useCheckRead<WithData<LegacyCheck[]>>(path, Boolean(serverId));
  const choices = read.error ? undefined : read.data?.data;
  const entries = choices?.map(({ label, target }, index) => ({ value: String(index), label: legacyOptionLabel(label, target) })) ?? [];
  const choice = chosen?.serverId === serverId ? chosen?.item : null;
  const item = choice === null || choice === undefined ? undefined : choices?.[Number(choice)];
  if (!serverId) return null;
  return (
    <div className='space-y-3 pt-2'>
      <p className='text-sm text-muted-foreground'>{t('agentChecks.legacyHint')}</p>
      <BoundServerSelect servers={servers} value={serverId} onValueChange={setServer} />
      {!choices ? <ReadFeedback error={read.error} retry={read.reload} identity={path} /> : choices.length === 0 ? (
        <p className='text-sm text-muted-foreground'>{t('agentChecks.legacyEmpty')}</p>
      ) : <div className='flex flex-wrap items-end gap-2'>
        <div className='flex min-w-0 flex-1 flex-col gap-2'>
          <FieldLabel htmlFor={itemId}>{t('agentChecks.legacyTarget')}</FieldLabel>
          <Select<string> items={entries} value={choice ?? null} onValueChange={(next) => { if (next !== null) setChosen({ serverId, item: next }); }}>
            <SelectTrigger id={itemId} className='w-full'><SelectValue placeholder={t('agentChecks.legacySelect')} /></SelectTrigger>
            <SelectContent>{entries.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        <Button type='button' variant='outline' disabled={!item} onClick={() => { if (item) onChoose(item, serverId); }}>{t('agentChecks.legacyUse')}</Button>
      </div>}
    </div>
  );
}
