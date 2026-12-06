import { useToaster } from '@nocobase/app-client';
import { useUserPreference, useUserPreferenceStore } from '@nocobase/app-plugin-users/client/preferences';
import { useTranslation } from '@nocobase/i18n/client';
import { Pin } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import { FieldLabel } from '#components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { useInventoryAccess } from '../inventory/model.js';
import { AccessFeedback, ReadFeedback } from '../inventory/feedback.js';
import { useBoundServers, type BoundServer } from './bound-servers.js';

const pinsKey = 'host-agents.pinned-servers';
const noPins: readonly string[] = [];

function parsePins(value: unknown): readonly string[] | undefined {
  if (Array.isArray(value) && value.every((id): id is string => typeof id === 'string')) return value;
}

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
  readonly page: 'monitoring' | 'operations';
  readonly children: (server: BoundServer) => ReactNode;
}) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const view = useInventoryAccess('servers', 'view');
  const read = useBoundServers(view.can);
  const servers = read.servers;
  const requested = params.get('server');
  const selected = requested === null ? servers?.[0] : servers?.find(({ id }) => id === requested);
  const [pins, , { loaded }] = useUserPreference(pinsKey, { defaultValue: noPins, parse: parsePins });
  const store = useUserPreferenceStore();
  const toast = useToaster();
  const [saving, setSaving] = useState(false);
  const pinned = selected ? pins.includes(selected.id) : false;

  function selectServer(id: string) {
    if (id === selected?.id) return;
    const next = new URLSearchParams(params);
    next.set('server', id);
    setParams(next);
  }

  async function togglePin(id: string) {
    if (!store?.loaded || saving) return;
    setSaving(true);
    try {
      const current = parsePins(store.get(pinsKey)) ?? noPins;
      await store.set(pinsKey, current.includes(id) ? current.filter((pin) => pin !== id) : [...current, id]);
    } catch {
      toast.show({ type: 'error', title: t('hostAgents.workspace.pinSaveFailed') });
    } finally {
      setSaving(false);
    }
  }

  const selection = view.can && servers?.length ? (
    <div className='flex max-w-full min-w-0 items-end gap-2'>
      <div className='w-64 max-w-full min-w-0'><BoundServerSelect servers={servers} value={selected?.id ?? null} onValueChange={selectServer} /></div>
      {selected ? <Button type='button' size='icon' variant='outline' className='max-md:size-11' disabled={!loaded || saving} aria-pressed={pinned}
        aria-label={t(pinned ? 'hostAgents.workspace.unpinServer' : 'hostAgents.workspace.pinServer', { server: selected.name || selected.id })}
        title={t(pinned ? 'hostAgents.workspace.unpinServer' : 'hostAgents.workspace.pinServer', { server: selected.name || selected.id })}
        onClick={() => void togglePin(selected.id)}>
        <Pin aria-hidden='true' className={pinned ? 'fill-current text-primary' : undefined} />
      </Button> : null}
    </div>
  ) : undefined;
  return (
    <PageContainer>
      <PageHeader eyebrow={t('hostAgents.workspace.group')} title={t(`hostAgents.workspace.${page}`)} actions={selection} />
      {!view.can ? <AccessFeedback access={view} /> : !servers ? <ReadFeedback error={read.error} retry={read.reload} identity={read.path} /> : selected ? (
        <div className='grid min-w-0 items-start gap-4 md:grid-cols-[10rem_minmax(0,1fr)] xl:grid-cols-[12rem_minmax(0,1fr)]'>
          <PinnedServers servers={servers} ids={pins} selectedId={selected.id} onSelect={selectServer} />
          <div key={selected.id} className='min-w-0'>{children(selected)}</div>
        </div>
      ) : <p className='text-sm text-muted-foreground'>{t(requested && servers.length ? 'agentTelemetry.serverUnavailable' : 'hostAgents.workspace.noBound')}</p>}
    </PageContainer>
  );
}

function PinnedServers({ servers, ids, selectedId, onSelect }: {
  readonly servers: readonly BoundServer[];
  readonly ids: readonly string[];
  readonly selectedId: string;
  readonly onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const headingId = useId();
  const available = new Map(servers.map((server) => [server.id, server]));
  const pinned = Array.from(new Set(ids)).flatMap((id) => available.get(id) ?? []);

  return (
    <section aria-labelledby={headingId} className='min-w-0 border-b pb-3 md:border-r md:border-b-0 md:pr-3 md:pb-0'>
      <h2 id={headingId} className='mb-2 text-sm font-medium text-muted-foreground'>{t('hostAgents.workspace.pinnedServers')}</h2>
      {pinned.length === 0 ? <p className='text-sm text-muted-foreground'>{t('hostAgents.workspace.noPinnedServers')}</p> : (
        <ul className='flex gap-1 overflow-x-auto px-1 py-1 md:flex-col md:overflow-visible'>
          {pinned.map(({ id, name }) => (
            <li key={id} className='min-w-0 shrink-0'>
              <Button type='button' variant={id === selectedId ? 'secondary' : 'ghost'} aria-pressed={id === selectedId}
                title={name || id} onClick={() => onSelect(id)} className='max-w-48 justify-start max-md:h-11 md:w-full'>
                <span className='truncate'>{name || id}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
