import { useTranslation } from '@nocobase/i18n/client';
import { useId, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { useInventoryAccess } from '../inventory/model.js';
import { AccessFeedback, ReadFeedback } from '../inventory/feedback.js';
import { useBoundServers, type BoundServer } from './bound-servers.js';

export function BoundServerSelect({ servers, value, onValueChange }: {
  readonly servers: readonly BoundServer[];
  readonly value: string | null;
  readonly onValueChange: (id: string) => void;
}) {
  const labelId = useId();
  const { t } = useTranslation();
  const items = servers.map(({ id, name }) => ({ value: id, label: name || id }));
  items.sort((left, right) => left.label.localeCompare(right.label, undefined, { numeric: true }) || left.value.localeCompare(right.value));
  return (
    <div className='flex min-w-0 flex-col gap-2'>
      <FieldLabel htmlFor={labelId}>{t('hostAgents.workspace.server')}</FieldLabel>
      <Select<string> items={items} value={value} onValueChange={(next) => { if (next !== null) onValueChange(next); }}>
        <SelectTrigger id={labelId} className='w-full sm:min-w-56'><SelectValue /></SelectTrigger>
        <SelectContent>{items.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
      </Select>
    </div>
  );
}

export function AgentWorkspace({ page, children }: {
  readonly page: 'health' | 'monitoring' | 'operations';
  readonly children: (server: BoundServer) => ReactNode;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const view = useInventoryAccess('servers', 'view');
  const read = useBoundServers(view.can);
  const servers = read.servers;
  const selected = servers?.find(({ id }) => id === params.get('server')) ?? servers?.[0];
  return (
    <PageContainer>
      <PageHeader eyebrow={t('hostAgents.workspace.group')} title={t(`hostAgents.workspace.${page}`)} />
      {!view.can ? <AccessFeedback access={view} /> : !servers ? <ReadFeedback error={read.error} retry={read.reload} identity={read.path} /> : selected ? (
        <>
          <div className='w-full sm:w-fit'><BoundServerSelect servers={servers} value={selected.id} onValueChange={(id) => {
            const next = new URLSearchParams(params);
            next.set('server', id);
            setParams(next);
          }} /></div>
          <div key={selected.id} className='min-w-0'>{children(selected)}</div>
        </>
      ) : <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.noBound')}</p>}
    </PageContainer>
  );
}
