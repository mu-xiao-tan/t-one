import { resolveListState, useApiClient, useClientApplication } from '@nocobase/app-client';
import { useAuthorizationRevision } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ColumnDef } from '@tanstack/react-table';
import { BellOff, Plus } from 'lucide-react';
import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { DataTable, DataTableColumnHeader, DataTableSearch } from '#components/data-table';
import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { Button } from '#components/ui/button';
import { Card, CardAction, CardContent, CardHeader, CardTitle } from '#components/ui/card';
import { Checkbox } from '#components/ui/checkbox';
import { useDataChange } from '#hooks/use-data-changes';
import { useListData } from '#hooks/use-list-data';
import { useListLocation } from '#hooks/use-list-location';
import { readTableUrlState, useTableUrlState } from '#hooks/use-table-url-state';
import { inventoryExpiryBounds } from '../../../shared/inventory-expiry.js';
import { inventory, supportsInventoryBatch, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { inventoryRoutes, supportsExpiry } from './catalog.js';
import { useAgentSummaries, type AgentSummary } from '../host-agents/model.js';
import { AgentSummaryValue } from '../host-agents/status.js';
import { InventoryExpiryQuickFilters, InventoryExpiryValue } from './expiry.js';
import { AccessFeedback } from './feedback.js';
import { InventoryListFilters } from './list-filters.js';
import { filterFields, inventoryPageSize, inventoryPath, maxSearchLength, readFilters, recordName, resetFilters, safeWebsite, selectedIds, summaryFields, useInventoryAccess, useInventoryRoute, type ChoiceList, type InventoryList, type InventoryRecord } from './model.js';
import { InventoryRecordLink, InventoryRowActions, InventoryValue, visibleSummary } from './values.js';
import { InventoryFieldsProvider, useInventoryFields } from './permissions.js';
import { ProviderCountLink, ProviderLogo, ProviderLogoImage } from './provider-links.js';
import { WorkbookTools } from './workbook.js';

const noRows: readonly InventoryRecord[] = [];
// choices 的 ids 查询一次最多接受 100 项；多选关系跨行合并后需要分批。
const choiceBatchSize = 100;
const providerCounts = ['servers', 'domains'] as const;
// 不含固定的标题、勾选和操作列；域名部署默认显示所有可读列。
const defaultColumns: Record<InventoryKind, readonly string[] | undefined> = {
  providers: ['website', 'serversCount', 'domainsCount', 'notes'],
  servers: ['publicIps', 'privateIps', 'cpu', 'memory', 'disk', 'bandwidth', 'os', 'provider', 'expiresAt', 'assignee'],
  domains: ['owner', 'registeredAt', 'expiresAt', 'registrar', 'assignee'],
  deployments: undefined,
  dockers: ['image', 'server', 'ports', 'deployments'],
};
type RelationChoices = { labels: Map<string, string>; logos: Map<string, string> };
const emptyRelationChoices: ReadonlyMap<string, RelationChoices> = new Map();
const RelationChoicesContext = createContext(emptyRelationChoices);
const noIds: readonly string[] = [];

export interface InventoryOutlet {
  readonly selected: readonly InventoryRecord[];
  readonly clearSelection: () => void;
}

export default function InventoryPage() {
  const { kind } = useInventoryRoute();
  const view = useInventoryAccess(kind, 'view');
  const revision = useAuthorizationRevision();
  const { t } = useTranslation();
  return (
    <PageContainer>
      {view.can ? <InventoryFieldsProvider key={`${kind}:${revision}`} kind={kind}><InventoryListPage kind={kind} /></InventoryFieldsProvider> : (
        <>
          <PageHeader title={t(`inventory.${kind}.title`)} description={t(`inventory.${kind}.description`)} />
          <AccessFeedback access={view} />
          <Outlet />
        </>
      )}
    </PageContainer>
  );
}

function InventoryListPage({ kind }: { readonly kind: InventoryKind }) {
  const { t } = useTranslation();
  const { runtime } = useClientApplication();
  const columnPreferencesKey = `t-one:${runtime.basename}:columns:v1:${kind}`;
  const { active, params, setParams } = useListLocation();
  const location = useLocation();
  const search = active ? location.search : params.size ? `?${params}` : location.search;
  const root = `/${inventoryRoutes[kind]}`;
  const { titleField, fields: businessFields } = inventory[kind];
  const create = useInventoryAccess(kind, 'create');
  const edit = useInventoryAccess(kind, 'edit');
  const remove = useInventoryAccess(kind, 'delete');
  const batchEnabled = supportsInventoryBatch(kind);
  const batch = useInventoryAccess(kind, 'batchEdit', batchEnabled);
  const { fields: permissions } = useInventoryFields();
  const canBatch = batchEnabled && batch.can && Boolean(permissions?.batchEdit.length);
  // 只有服务端确认可读的字段才能加入列配置、排序或关联请求。
  const desktopFields = businessFields.filter(({ key }) => key !== titleField && (kind !== 'providers' || key !== 'logoUrl') && permissions?.view.includes(key));
  const cardFields = visibleSummary(kind, summaryFields[kind]).filter(({ key }) => permissions?.view.includes(key));
  const today = supportsExpiry(kind) ? inventoryExpiryBounds().today : undefined;
  const showExpiry = today !== undefined && permissions?.view.includes('expiresAt');
  const sortColumns = permissions?.sort ?? [];
  const tableOptions = { defaultPageSize: inventoryPageSize, sortColumns };
  const filters = readFilters(kind, params);
  const { paginationState, sortingState } = readTableUrlState(params, tableOptions);
  const remote = new URLSearchParams({ page: String(paginationState.pageIndex + 1), pageSize: String(paginationState.pageSize) });
  for (const [key, value] of Object.entries(filters)) if (value) remote.set(key, value);
  const currentSort = params.has('sort') ? sortingState[0] : undefined;
  if (currentSort) {
    remote.set('sort', currentSort.id);
    remote.set('order', currentSort.desc ? 'desc' : 'asc');
  }
  const listPath = inventoryPath(kind);
  const path = `${listPath}?${remote}`;
  const request = useListData<InventoryList>(path, { active, scopes: kind === 'providers' ? [listPath, 'inventory/servers', 'inventory/domains'] : [listPath] });
  const readable = permissions?.view;
  const showLogo = readable?.includes('logoUrl');
  const rows = request.data?.data ?? noRows;
  const agents = useAgentSummaries(kind === 'servers' && !request.error ? rows.map(({ id }) => id) : noIds, active);
  const agentSummaries = agents.error ? undefined : agents.data?.data;
  const agentUnavailable = Boolean(agents.error);
  const filtered = Boolean(filters.q || filters.conditions || filterFields(kind).some(({ key }) => Object.hasOwn(filters, key)));
  const table = useTableUrlState({ ...tableOptions, active, revision: request.revision, rowCount: request.loading || request.error ? undefined : request.data?.meta.total });
  const state = resolveListState({ data: request.data, error: table.error ?? request.error }, rows.length, filtered);
  const [selection, setSelection] = useState<{ readonly path: string; readonly ids: readonly string[] }>({ path, ids: noIds });
  const canBatchRemove = batchEnabled && remove.can;
  const selectable = canBatch || canBatchRemove;
  function canSelect(row: InventoryRecord) {
    return (canBatch && row.allowedActions?.batchEdit) || (canBatchRemove && row.allowedActions?.delete);
  }
  const eligible = selectable ? rows.filter(canSelect) : noRows;
  const selected = selection.path === path ? eligible.filter((row) => selection.ids.includes(row.id)) : noRows;
  const chosen = new Set(selected.map(({ id }) => id));
  const batchCount = canBatch ? selected.filter((row) => row.allowedActions?.batchEdit).length : 0;
  const removeCount = canBatchRemove ? selected.filter((row) => row.allowedActions?.delete).length : 0;
  function selectRow(record: InventoryRecord) {
    return canSelect(record) ? <RowCheckbox kind={kind} row={record} checked={chosen.has(record.id)} onChange={(checked) => setSelection({ path, ids: checked ? [...chosen, record.id] : [...chosen].filter((id) => id !== record.id) })} /> : null;
  }
  const columnLabel = (key: string) => {
    if (key === 'createdAt') return t('inventory.createdAt');
    if (key === 'updatedAt') return t('inventory.updatedAt');
    if (key === 'serversCount') return t('inventory.providerLinks.serversColumn');
    if (key === 'domainsCount') return t('inventory.providerLinks.domainsColumn');
    if (key === 'hostAgent') return t('hostAgents.title');
    return t(`inventory.fields.${kind}.${key}`);
  };

  function update(changes: Readonly<Record<string, string | undefined>>) {
    if (!active) return;
    setSelection({ path, ids: noIds });
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      next.delete('page');
      return next;
    }, { replace: true });
  }

  const columns: ColumnDef<InventoryRecord>[] = [];
  if (selectable) columns.push({
    id: 'select', enableSorting: false, enableHiding: false,
    header: () => <Checkbox aria-label={t('inventory.selectAll')} checked={eligible.length > 0 && chosen.size === eligible.length} indeterminate={chosen.size > 0 && chosen.size < eligible.length} disabled={!eligible.length || Boolean(request.error)} onCheckedChange={(checked) => setSelection({ path, ids: checked ? eligible.map(({ id }) => id) : noIds })} />,
    cell: ({ row: { original } }) => selectRow(original),
  });
  const canReadName = permissions?.view.includes(titleField) ?? rows.some((row) => Object.hasOwn(row, titleField));
  // 名称始终是记录的主入口；没有名称字段权限时保留可点击的占位名称。
  columns.push({ accessorKey: titleField, enableHiding: false, header: ({ column }) => <DataTableColumnHeader column={column} title={columnLabel(titleField)} />, cell: ({ row }) => <InventoryName kind={kind} record={row.original} search={search} showName={canReadName} showLogo={showLogo} /> });
  if (kind === 'servers') columns.push({
    id: 'hostAgent', enableSorting: false,
    header: () => columnLabel('hostAgent'),
    cell: ({ row }) => <AgentSummaryValue agent={agentSummaries?.[row.original.id]} unavailable={agentUnavailable} />,
  });
  const configurable = new Map<string, ColumnDef<InventoryRecord>>();
  for (const field of desktopFields) {
    configurable.set(field.key, { accessorKey: field.key, header: ({ column }) => <DataTableColumnHeader column={column} title={columnLabel(field.key)} />, cell: ({ row }) => (
      <InventoryTableValue field={field} record={row.original} today={today} />
    ) });
  }
  for (const related of providerCounts) {
    if (kind !== 'providers' || !rows.some((row) => row.relatedCounts?.[related] !== undefined)) continue;
    const id = `${related}Count`;
    configurable.set(id, { id, enableSorting: false, header: () => columnLabel(id), cell: ({ row }) => <ProviderCountLink record={row.original} kind={related} /> });
  }
  if (permissions?.view.includes('updatedAt')) configurable.set('updatedAt', { accessorKey: 'updatedAt', header: ({ column }) => <DataTableColumnHeader column={column} title={columnLabel('updatedAt')} />, cell: ({ row }) => <InventoryValue value={row.original.updatedAt} /> });
  if (permissions?.view.includes('createdAt')) configurable.set('createdAt', { accessorKey: 'createdAt', header: ({ column }) => <DataTableColumnHeader column={column} title={columnLabel('createdAt')} />, cell: ({ row }) => <InventoryValue value={row.original.createdAt} /> });
  const defaults = defaultColumns[kind];
  for (const id of defaults ?? []) {
    const column = configurable.get(id);
    if (!column) continue;
    columns.push(column);
    configurable.delete(id);
  }
  columns.push(...configurable.values());
  if (edit.can || remove.can) columns.push({
    id: 'actions', enableSorting: false, enableHiding: false,
    header: () => <span className='sr-only'>{t('inventory.rowActions')}</span>,
    cell: ({ row }) => <InventoryRowActions kind={kind} record={row.original} canEdit={edit.can} canDelete={remove.can} allowedFields={permissions?.edit} />,
  });

  const tableView = (
    <DataTable
      columns={columns} data={rows} getRowId={({ id }) => id} manualPagination manualSorting
      rowCount={request.data?.meta.total} paginationState={paginationState} sortingState={sortingState}
      onPaginationChange={(updater) => { setSelection({ path, ids: noIds }); table.onPaginationChange(updater); }} onSortingChange={(updater) => { setSelection({ path, ids: noIds }); table.onSortingChange(updater); }}
      pageSizeOptions={table.pageSizeOptions} sortableColumns={table.sortableColumns} getColumnLabel={(column) => columnLabel(column.id)} showSelectedCount={false}
      listState={state} loading={active && request.loading} loadingIdentity={path}
      search={<DataTableSearch value={filters.q} label={t(`inventory.${kind}.search`)} onSearch={(q) => { const trimmed = q.slice(0, maxSearchLength); if (trimmed !== filters.q) update({ q: trimmed }); }} />}
      toolbar={() => <InventoryListFilters kind={kind} filters={filters} allowed={readable} onApply={update} />}
      columnPreferencesKey={columnPreferencesKey}
      defaultHiddenColumns={defaults && [...configurable.keys()]}
      pinActions
      toolbarEnd={showExpiry ? <InventoryExpiryQuickFilters path={listPath} filters={filters} active={active}
        canReadReminders={Boolean(readable?.includes('remind'))} onChange={(expiry) => update({ expiry })} /> : null}
      filtered={filtered} onClearFilters={() => update({ q: undefined, ...resetFilters(kind) })}
      onRetry={request.reload} emptyMessage={t(`inventory.${kind}.empty`)}
      renderCard={({ original }, card) => <InventoryCard kind={kind} record={original} search={search} fields={cardFields} actions={card.actions} select={selectRow(original)} today={today} showName={canReadName} showLogo={showLogo} agent={agentSummaries?.[original.id]} agentUnavailable={agentUnavailable} />}
    />
  );

  return (
    <>
      <PageHeader title={t(`inventory.${kind}.title`)} description={t(`inventory.${kind}.description`)} actions={(
        <>
          {create.can && request.data && !request.error && permissions && inventory[kind].fields.every(({ key, required }) => !required || permissions.create.includes(key)) ? (
            <Button nativeButton={false} render={<Link to={{ pathname: `${root}/new`, search }} />} aria-label={t(`inventory.${kind}.new`)}>
              <Plus aria-hidden='true' /><span className='hidden sm:inline'>{t(`inventory.${kind}.new`)}</span>
            </Button>
          ) : null}
          {batchCount > 0 && !request.error ? (
            <Button variant='outline' nativeButton={false} render={<Link to={{ pathname: `${root}/batch`, search }} />}>
              {t('inventory.batch.selected', { count: batchCount })}
            </Button>
          ) : null}
          {removeCount > 0 && !request.error ? (
            <Button variant='outline' className='text-destructive' nativeButton={false} render={<Link to={{ pathname: `${root}/batch-remove`, search }} />}>
              {t('inventory.batchRemove.selected', { count: removeCount })}
            </Button>
          ) : null}
          <WorkbookTools kind={kind} search={search} filters={filters} sort={currentSort?.id} order={currentSort ? (currentSort.desc ? 'desc' : 'asc') : undefined} />
        </>
      )} />
      <InventoryRelationLabels kind={kind} fields={desktopFields} rows={rows} active={active}>
        {tableView}
      </InventoryRelationLabels>
      <Outlet context={{ selected, clearSelection: () => setSelection({ path, ids: noIds }) } satisfies InventoryOutlet} />
    </>
  );
}

function RowCheckbox({ kind, row, checked, onChange }: { readonly kind: InventoryKind; readonly row: InventoryRecord; readonly checked: boolean; readonly onChange: (checked: boolean) => void }) {
  const { t } = useTranslation();
  return <Checkbox aria-label={t('inventory.selectRow', { name: recordName(kind, row, t('inventory.unnamed')) })} checked={checked} onCheckedChange={onChange} />;
}

function InventoryName({ kind, record, search, showName, showLogo }: { readonly kind: InventoryKind; readonly record: InventoryRecord; readonly search: string; readonly showName: boolean; readonly showLogo?: boolean }) {
  const { t } = useTranslation();
  const { fields } = useInventoryFields();
  const disabled = record.enabled === false && fields?.view.includes('enabled');
  const reminderOff = record.remind === false && supportsExpiry(kind) && fields?.view.includes('remind');
  const reminderLabel = reminderOff ? t('inventory.reminderOff') : undefined;
  return (
    <span data-inventory-disabled={disabled || undefined} className='flex min-w-0 items-center gap-2 whitespace-normal md:min-w-32 md:max-w-64'>
      {kind === 'providers' && showLogo ? <ProviderLogo record={record} /> : null}
      {reminderLabel ? (
        <span role='img' aria-label={reminderLabel} title={reminderLabel} className='shrink-0 text-muted-foreground'>
          <BellOff aria-hidden='true' className='size-4' />
        </span>
      ) : null}
      <InventoryRecordLink kind={kind} record={showName ? record : { id: record.id }} search={search} />
    </span>
  );
}

function InventoryTableValue({ field, record, today }: { readonly field: InventoryField; readonly record: InventoryRecord; readonly today?: string }) {
  const choices = useContext(RelationChoicesContext).get(field.key);
  const labels = choices?.labels;
  const value = record[field.key];
  if (today && field.key === 'expiresAt') return <InventoryExpiryValue field={field} value={value} today={today} numericOnly />;
  if (field.target === 'providers' && typeof value === 'string') {
    const label = labels?.get(value);
    if (label) {
      const logo = choices?.logos.get(value);
      const content = logo ? <ProviderLogoImage key={logo} src={logo} alt={label} fallback={label} /> : label;
      const url = field.key === 'provider' ? record.managementUrl : undefined;
      return <div className='max-w-64 truncate' title={label}>{typeof url === 'string' && safeWebsite(url)
        ? <a className='inline-block text-primary underline underline-offset-4' href={url} target='_blank' rel='noreferrer'>{content}</a>
        : content}</div>;
    }
  }
  const numeric = field.type === 'integer' || field.type === 'number';
  const title = field.type === 'relation'
    ? selectedIds(value).flatMap((id) => labels?.get(id) ?? []).join(', ')
    : typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : undefined;
  return (
    <div className={numeric ? 'text-right tabular-nums' : 'max-w-64 truncate'} title={title || undefined}>
      <InventoryValue field={field} value={value} labels={labels} link />
    </div>
  );
}

function InventoryRelationLabels({ kind, fields, rows, active, children }: {
  readonly kind: InventoryKind;
  readonly fields: readonly InventoryField[];
  readonly rows: readonly InventoryRecord[];
  readonly active: boolean;
  readonly children: ReactNode;
}) {
  const api = useApiClient();
  const [revision, setRevision] = useState(0);
  const [choices, setChoices] = useState<{ key: string; data: ReadonlyMap<string, RelationChoices> }>();
  const listPath = inventoryPath(kind);
  const scopes = new Set([listPath]);
  const paths = fields.flatMap(({ key, target }) => {
    if (!target) return [];
    if (target !== 'users') scopes.add(inventoryPath(target));
    const ids = [...new Set(rows.flatMap((row) => selectedIds(row[key])))].toSorted();
    const batches: (readonly [field: string, path: string])[] = [];
    for (let start = 0; start < ids.length; start += choiceBatchSize) {
      const params = new URLSearchParams({ ids: ids.slice(start, start + choiceBatchSize).join(',') });
      if (target === 'providers') params.set('includeLogo', 'true');
      batches.push([key, `${listPath}/choices/${encodeURIComponent(key)}?${params}`]);
    }
    return batches;
  });
  const requestKey = JSON.stringify(paths);
  const resultKey = `${revision}:${requestKey}`;
  useDataChange([...scopes], () => setRevision((value) => value + 1));
  useEffect(() => {
    if (!active || requestKey === '[]') return;
    const controller = new AbortController();
    const batches = JSON.parse(requestKey) as typeof paths;
    void Promise.allSettled(batches.map(async ([field, path]) => {
      const data = await api.request<ChoiceList>({ path, signal: controller.signal });
      return { field, choices: data.data };
    })).then((results) => {
      if (controller.signal.aborted) return;
      const data = new Map<string, RelationChoices>();
      // 只采用 choices 返回的授权名称和标志，不显示不可读记录的 ID。
      for (const result of results) {
        if (result.status !== 'fulfilled') continue;
        const { field, choices } = result.value;
        const entries = data.get(field) ?? { labels: new Map<string, string>(), logos: new Map<string, string>() };
        for (const { id, label, logoUrl } of choices) {
          entries.labels.set(id, label);
          if (logoUrl) entries.logos.set(id, logoUrl);
        }
        data.set(field, entries);
      }
      setChoices({ key: resultKey, data });
    });
    return () => controller.abort();
  }, [active, api, requestKey, resultKey]);
  return <RelationChoicesContext.Provider value={choices?.key === resultKey ? choices.data : emptyRelationChoices}>{children}</RelationChoicesContext.Provider>;
}

function InventoryCard({ kind, record, search, fields, actions, select, today, showName, showLogo, agent, agentUnavailable }: {
  readonly kind: InventoryKind; readonly record: InventoryRecord; readonly search: string;
  readonly fields: readonly InventoryField[];
  readonly actions: React.ReactNode;
  readonly select: React.ReactNode;
  readonly today?: string;
  readonly showName: boolean;
  readonly showLogo?: boolean;
  readonly agent?: AgentSummary;
  readonly agentUnavailable: boolean;
}) {
  const { t } = useTranslation();
  const relationMaps = useContext(RelationChoicesContext);
  return (
    <Card size='sm' className='inventory-list-card'>
      <CardHeader className='has-data-[slot=card-action]:grid-cols-[minmax(0,1fr)_auto]'>
        <div className='flex min-w-0 items-center gap-3'>
          {select}
          <CardTitle className='min-w-0 wrap-anywhere'><InventoryName kind={kind} record={record} search={search} showName={showName} showLogo={showLogo} /></CardTitle>
        </div>
        {actions ? <CardAction>{actions}</CardAction> : null}
      </CardHeader>
      <CardContent>
        <dl className='grid min-w-0 gap-1 text-sm'>
          {kind === 'servers' ? (
            <div className='grid min-w-0 grid-cols-2 gap-2'>
              <dt className='text-muted-foreground'>{t('hostAgents.title')}</dt>
              <dd><AgentSummaryValue agent={agent} unavailable={agentUnavailable} /></dd>
            </div>
          ) : null}
          {fields.filter(({ key }) => record[key] != null).slice(0, 3).map((field) => (
            <div key={field.key} className='grid min-w-0 grid-cols-2 gap-2'>
              <dt className='text-muted-foreground'>{t(`inventory.fields.${kind}.${field.key}`)}</dt>
              <dd className='min-w-0 wrap-anywhere'>{today && field.key === 'expiresAt' ? <InventoryExpiryValue field={field} value={record[field.key]} today={today} numericOnly /> : <span className='line-clamp-2'><InventoryValue field={field} value={record[field.key]} labels={relationMaps.get(field.key)?.labels} /></span>}</dd>
            </div>
          ))}
          {kind === 'providers' ? providerCounts.map((related) => record.relatedCounts?.[related] === undefined ? null : (
            <div key={related} className='grid min-w-0 grid-cols-2 gap-2'>
              <dt className='text-muted-foreground'>{t(`inventory.providerLinks.${related}Column`)}</dt>
              <dd><ProviderCountLink record={record} kind={related} /></dd>
            </div>
          )) : null}
        </dl>
      </CardContent>
    </Card>
  );
}
