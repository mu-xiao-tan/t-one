import { useAuthorizationRevision, useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DataTableSearch } from '#components/data-table';
import { ListFeedback, ListFeedbackActions } from '#components/list-feedback';
import { RecordLink } from '#components/record-link';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Checkbox } from '#components/ui/checkbox';
import { useListData } from '#hooks/use-list-data';
import { AgentPaging } from '../../host-agents/history.js';
import { hostAgentResourceId, useAgentSummaries } from '../../host-agents/model.js';
import { AgentPanel } from '../../host-agents/panel.js';
import { AgentStamp, AgentSummaryValue } from '../../host-agents/status.js';
import { inventoryResource } from '../../inventory/catalog.js';
import { AccessFeedback, ReadFeedback } from '../../inventory/feedback.js';
import { inventoryPath, maxSearchLength, recordName, useInventoryAccess, type InventoryDetail, type InventoryList } from '../../inventory/model.js';
import { SettingsModulePage } from '../settings-module-page.js';
import { SettingsError } from '../shared.js';
import { AgentDefaults } from './defaults.js';
import { FleetWave } from './fleet-wave.js';
import { UpdateWaveForm } from './update-wave.js';

const serversPage = { resource: { type: 'page', id: inventoryResource('servers') }, action: 'access' } as const;
const pageSize = 20;
const serverIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;

export default function HostAgentSettings() {
  const { t } = useTranslation();
  const workflows = useCan('unrestricted');
  const page = useCan(serversPage);
  const view = useInventoryAccess('servers', 'view');
  const identity = useAuthorizationRevision();
  const [params] = useSearchParams();
  const id = params.get('server');
  return (
    <SettingsModulePage title={t('hostAgents.title')} description={t('hostAgents.description')}
      actions={workflows.can ? <Button type='button' variant='outline' nativeButton={false} render={<Link to='/settings/workflows/definitions' />}>{t('settings.workflows.title')}</Button> : null}>
      {!page.can ? <AccessFeedback access={page} /> : !view.can ? <AccessFeedback access={view} /> : (
        <div key={identity} className='space-y-4'>
          {id && serverIdPattern.test(id) ? <SelectedServer key={id} id={id} /> : <>
            {workflows.can ? <AgentDefaults /> : null}
            <ServersOverview />
          </>}
        </div>
      )}
    </SettingsModulePage>
  );
}

function ServersOverview() {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const pageParam = Number(params.get('page'));
  const page = Number.isSafeInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const waveAccess = useCan({ resource: { type: 'composite', id: hostAgentResourceId }, action: 'update' });
  const [selection, setSelection] = useState<{ key: string; ids: readonly string[] }>();
  const query = (params.get('q') ?? '').trim().slice(0, maxSearchLength);
  const path = inventoryPath('servers');
  const args = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (query) args.set('q', query);
  const list = useListData<InventoryList>(`${path}?${args}`, { scopes: [path] });
  const rows = list.error ? undefined : list.data?.data;
  const status = useAgentSummaries(rows?.map(({ id }) => id) ?? [], true);
  const summaries = status.error ? undefined : status.data?.data;
  const total = list.data?.meta.total ?? 0;
  const selectionKey = args.toString();
  const selected = waveAccess.can && selection?.key === selectionKey ? selection.ids : [];
  const invalidSelection = selected.length > 0 && !selected.every((id) => summaries?.[id]?.canUpdate);
  const previewCount = selected.filter((id) => summaries?.[id]?.previewUpdates === true).length;
  const channel = previewCount === 0 ? 'stable' : previewCount === selected.length ? 'preview' : 'mixed';

  function search(value: string) {
    const next = new URLSearchParams();
    if (value) next.set('q', value.slice(0, maxSearchLength));
    setSelection(undefined);
    setParams(next, { replace: true });
  }

  function changePage(value: number) {
    const next = new URLSearchParams(params);
    if (value > 1) next.set('page', String(value));
    else next.delete('page');
    setSelection(undefined);
    setParams(next);
  }

  return (
    <>
    {waveAccess.can ? <FleetWave /> : null}
    <Card>
      <CardHeader><CardTitle>{t('inventory.servers.title')}</CardTitle></CardHeader>
      <CardContent className='space-y-3'>
        <div className='sm:max-w-sm'>
          <DataTableSearch value={query} onSearch={search} label={t('inventory.servers.search')} />
        </div>
        {waveAccess.can ? <UpdateWaveForm selected={selected} invalidSelection={invalidSelection} channel={channel} onClear={() => setSelection(undefined)} /> : null}
        {list.error ? <SettingsError error={list.error} retry={list.reload} /> : !rows ? <ReadFeedback retry={list.reload} /> : rows.length ? (
          <ul className='divide-y rounded-md border'>
            {rows.map((record) => (
              <li key={record.id} className='grid gap-2 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center'>
                <div className='flex min-w-0 items-center gap-2'>
                  {waveAccess.can && summaries?.[record.id]?.canUpdate ? <Checkbox
                    aria-label={t('hostAgents.wave.select', { name: recordName('servers', record, t('inventory.unnamed')) })}
                    checked={selected.includes(record.id)}
                    onCheckedChange={(checked) => setSelection({ key: selectionKey, ids: checked ? [...selected, record.id] : selected.filter((id) => id !== record.id) })}
                  /> : null}
                  <RecordLink className='min-w-0 wrap-anywhere' to={`?${new URLSearchParams([...params, ['server', record.id]])}`}>
                    {recordName('servers', record, t('inventory.unnamed'))}
                  </RecordLink>
                </div>
                <div className='space-y-1'>
                  <AgentSummaryValue agent={summaries?.[record.id]} unavailable={Boolean(status.error)} />
                  {summaries?.[record.id]?.previewUpdates === true ? <p className='text-xs text-muted-foreground'>{t('hostAgents.update.previewAgent')}</p> : null}
                </div>
                {summaries?.[record.id]?.lastSeen ? (
                  <span className='text-muted-foreground'><span className='sr-only'>{t('hostAgents.lastSeen')}: </span><AgentStamp value={summaries[record.id]?.lastSeen ?? null} /></span>
                ) : null}
              </li>
            ))}
          </ul>
        ) : <>
          <ListFeedback state={query ? 'no-results' : 'empty'} empty={t('inventory.servers.empty')} />
          {query ? <ListFeedbackActions state='no-results' onClear={() => search('')} /> : null}
        </>}
        {rows && (page > 1 || total > pageSize) ? <AgentPaging page={page} pageSize={pageSize} total={total} busy={list.loading} onPage={changePage} /> : null}
      </CardContent>
    </Card>
    </>
  );
}

function SelectedServer({ id }: { readonly id: string }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const path = inventoryPath('servers', id);
  const read = useListData<InventoryDetail>(path, { scopes: [path] });
  const record = read.error ? undefined : read.data?.data;
  const back = new URLSearchParams(params);
  back.delete('server');
  return (
    <Card>
      <CardHeader className='flex flex-wrap items-center justify-between gap-2'>
        <CardTitle className='min-w-0 wrap-anywhere'>{record ? recordName('servers', record, t('inventory.unnamed')) : t('inventory.servers.detail')}</CardTitle>
        <Button type='button' nativeButton={false} size='sm' variant='outline' render={<Link to={{ search: back.size ? `?${back}` : '' }} />}>
          {t('hostAgents.backToServers')}
        </Button>
      </CardHeader>
      <CardContent>
        {record ? <AgentPanel serverId={record.id} management /> : <ReadFeedback error={read.error} retry={read.reload} identity={path} />}
      </CardContent>
    </Card>
  );
}
