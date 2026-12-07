import { useAuthorizationRevision, useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { Activity, useLayoutEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { DataTableSearch } from '#components/data-table';
import { ListFeedback, ListFeedbackActions } from '#components/list-feedback';
import { RecordLink } from '#components/record-link';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Checkbox } from '#components/ui/checkbox';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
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
const agentUpdate = { resource: { type: 'composite', id: hostAgentResourceId }, action: 'update' } as const;
const pageSize = 20;
const serverIdPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const tabTriggerClass = 'min-h-11 sm:min-h-0';
type SettingsTab = 'servers' | 'defaults' | 'fleet';

export default function HostAgentSettings() {
  const { t } = useTranslation();
  const unrestricted = useCan('unrestricted');
  const page = useCan(serversPage);
  const view = useInventoryAccess('servers', 'view');
  const identity = useAuthorizationRevision();
  const [params] = useSearchParams();
  const id = params.get('server');
  return (
    <SettingsModulePage title={t('hostAgents.title')} description={t('hostAgents.description')}
      actions={unrestricted.can ? <Button type='button' variant='outline' nativeButton={false} render={<Link to='/settings/workflows/definitions' />}>{t('settings.workflows.title')}</Button> : null}>
      {!page.can ? <AccessFeedback access={page} /> : !view.can ? <AccessFeedback access={view} /> : (
        id && serverIdPattern.test(id)
          ? <SelectedServer key={`${identity}:${id}`} id={id} />
          : <HostAgentTabs key={identity} canEditDefaults={unrestricted.can} />
      )}
    </SettingsModulePage>
  );
}

function HostAgentTabs({ canEditDefaults }: { readonly canEditDefaults: boolean }) {
  const { t } = useTranslation();
  const { can: canUpdate } = useCan(agentUpdate);
  const [selection, setSelection] = useState<{ tab: SettingsTab; defaults: boolean; fleet: boolean }>({
    tab: 'servers', defaults: false, fleet: false,
  });
  const active = (selection.tab === 'defaults' && !canEditDefaults) || (selection.tab === 'fleet' && !canUpdate)
    ? 'servers' : selection.tab;
  const tabRowRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const row = tabRowRef.current;
    const tab = row?.querySelector('[aria-selected="true"]');
    if (!row || !tab) return;
    const bounds = row.getBoundingClientRect();
    const target = tab.getBoundingClientRect();
    if (target.left < bounds.left) row.scrollLeft += target.left - bounds.left;
    else if (target.right > bounds.right) row.scrollLeft += target.right - bounds.right;
  }, [active, canEditDefaults, canUpdate]);

  return (
    <Tabs className='min-w-0 gap-4' value={active} onValueChange={(tab: unknown) => {
      if (tab === 'servers' || (tab === 'defaults' && canEditDefaults) || (tab === 'fleet' && canUpdate)) {
        setSelection((current) => ({ tab, defaults: current.defaults || tab === 'defaults', fleet: current.fleet || tab === 'fleet' }));
      }
    }}>
      {canEditDefaults || canUpdate ? (
        <div ref={tabRowRef} className='max-w-full overflow-x-auto px-1 py-1'>
          <TabsList variant='line' aria-label={t('hostAgents.title')}>
            <TabsTrigger value='servers' className={tabTriggerClass}>{t('hostAgents.settingsTabs.servers')}</TabsTrigger>
            {canEditDefaults ? <TabsTrigger value='defaults' className={tabTriggerClass}>{t('hostAgents.settingsTabs.defaults')}</TabsTrigger> : null}
            {canUpdate ? <TabsTrigger value='fleet' className={tabTriggerClass}>{t('hostAgents.settingsTabs.fleet')}</TabsTrigger> : null}
          </TabsList>
        </div>
      ) : null}
      {/* 首次访问后保留表单和选择；切换不走路由，离开本页仍由各表单的 guard 处理。 */}
      <TabsContent value='servers' keepMounted className='min-w-0'>
        <ServersOverview active={active === 'servers'} canUpdate={canUpdate} />
      </TabsContent>
      {canEditDefaults ? <TabsContent value='defaults' keepMounted className='min-w-0'>
        {selection.defaults ? <AgentDefaults /> : null}
      </TabsContent> : null}
      {canUpdate ? <TabsContent value='fleet' keepMounted className='min-w-0'>
        {selection.fleet ? <FleetWave active={active === 'fleet'} /> : null}
      </TabsContent> : null}
    </Tabs>
  );
}

function ServersOverview({ active, canUpdate }: { readonly active: boolean; readonly canUpdate: boolean }) {
  const { t } = useTranslation();
  const [params, setParams] = useSearchParams();
  const pageParam = Number(params.get('page'));
  const page = Number.isSafeInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const [selection, setSelection] = useState<{ key: string; ids: readonly string[] }>();
  const query = (params.get('q') ?? '').trim().slice(0, maxSearchLength);
  const path = inventoryPath('servers');
  const args = new URLSearchParams({ page: String(page), pageSize: String(pageSize) });
  if (query) args.set('q', query);
  const list = useListData<InventoryList>(`${path}?${args}`, { active, scopes: [path] });
  const rows = list.error ? undefined : list.data?.data;
  const status = useAgentSummaries(rows?.map(({ id }) => id) ?? [], active);
  const summaries = status.error ? undefined : status.data?.data;
  const total = list.data?.meta.total ?? 0;
  const selectionKey = args.toString();
  // 导航可能被未保存表单拦截；只在新的查询或页码生效后清除勾选。
  if (selection && selection.key !== selectionKey) setSelection(undefined);
  const selected = canUpdate && selection?.key === selectionKey ? selection.ids : [];
  const invalidSelection = selected.length > 0 && !selected.every((id) => summaries?.[id]?.canUpdate);
  const previewCount = selected.filter((id) => summaries?.[id]?.previewUpdates === true).length;
  const channel = previewCount === 0 ? 'stable' : previewCount === selected.length ? 'preview' : 'mixed';

  function search(value: string) {
    const next = new URLSearchParams(params);
    next.delete('page');
    if (value) next.set('q', value.slice(0, maxSearchLength));
    else next.delete('q');
    setParams(next, { replace: true });
  }

  function changePage(value: number) {
    const next = new URLSearchParams(params);
    if (value > 1) next.set('page', String(value));
    else next.delete('page');
    setParams(next);
  }

  function detailSearch(id: string) {
    const next = new URLSearchParams(params);
    next.set('server', id);
    return `?${next}`;
  }

  return (
    <Card>
      <CardHeader><CardTitle>{t('inventory.servers.title')}</CardTitle></CardHeader>
      <CardContent className='space-y-3'>
        <div className='sm:max-w-sm'>
          {/* 隐藏时暂停搜索防抖，避免在其他页签打开时修改列表地址。 */}
          <Activity mode={active ? 'visible' : 'hidden'}>
            <DataTableSearch value={query} onSearch={search} label={t('inventory.servers.search')} />
          </Activity>
        </div>
        {canUpdate ? <UpdateWaveForm selected={selected} invalidSelection={invalidSelection} channel={channel} onClear={() => setSelection(undefined)} /> : null}
        {list.error ? <SettingsError error={list.error} retry={list.reload} /> : !rows ? <ReadFeedback retry={list.reload} /> : rows.length ? (
          <ul className='divide-y rounded-md border'>
            {rows.map((record) => (
              <li key={record.id} className='grid gap-2 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center'>
                <div className='flex min-w-0 items-center gap-2'>
                  {canUpdate && summaries?.[record.id]?.canUpdate ? <Checkbox
                    aria-label={t('hostAgents.wave.select', { name: recordName('servers', record, t('inventory.unnamed')) })}
                    checked={selected.includes(record.id)}
                    onCheckedChange={(checked) => setSelection({ key: selectionKey, ids: checked ? [...selected, record.id] : selected.filter((id) => id !== record.id) })}
                  /> : null}
                  <RecordLink className='min-w-0 wrap-anywhere' to={detailSearch(record.id)}>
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
