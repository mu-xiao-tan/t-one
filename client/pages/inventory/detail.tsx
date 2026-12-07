import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { Outlet, useMatch } from 'react-router';
import { RouteDrawer } from '#components/route-drawer';
import { RecordLink } from '#components/record-link';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import { useListData } from '#hooks/use-list-data';
import { inventoryExpiryBounds } from '../../../shared/inventory-expiry.js';
import { inventory, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { isProviderLogoThumbnail, providerLogoSource } from '../../../shared/provider-logo-url.js';
import { AgentPanel } from '../host-agents/panel.js';
import { inventoryResource, inventoryRoutes, overlayTitle, supportsExpiry } from './catalog.js';
import { useChoiceLabels } from './choices.js';
import { InventoryExpiryValue } from './expiry.js';
import { groupInventoryFields, type InventoryFieldGroupId } from './field-groups.js';
import { AccessFeedback, OverlayCancel, ReadFeedback } from './feedback.js';
import { inventoryPath, recordName, selectedIds, useInventoryAccess, useInventoryRoute, type InventoryDetail, type InventoryRecord } from './model.js';
import { InventoryRowActions, InventoryValue } from './values.js';
import { useInventoryFields } from './permissions.js';
import { ProviderLogoImage } from './provider-links.js';
import { ServerMaintenance } from './maintenance.js';
import { ServerResources, useServerResourceAccess } from './server-resources.js';

export default function InventoryDetails() {
  const { kind, id = '' } = useInventoryRoute();
  const { t } = useTranslation();
  const view = useInventoryAccess(kind, 'view');
  const edit = useInventoryAccess(kind, 'edit');
  const remove = useInventoryAccess(kind, 'delete');
  const { fields } = useInventoryFields();
  const path = inventoryPath(kind, id);
  const request = useListData<InventoryDetail>(path, { active: view.can && Boolean(id), scopes: [path] });
  const record = view.can && !request.error ? request.data?.data : undefined;
  const title = record ? recordName(kind, record, t('inventory.unnamed')) : t(overlayTitle(kind, 'detail'));
  return (
    <RouteDrawer
      className={record && supportsExpiry(kind) ? 'inventory-expiry-drawer' : undefined}
      title={title}
      headerActions={record ? <InventoryRowActions kind={kind} record={record} canEdit={edit.can} canDelete={remove.can} allowedFields={fields?.edit} detail /> : null}
      footer={<OverlayCancel />}
    >
      {!view.can ? <AccessFeedback access={view} /> : !record ? <ReadFeedback identity={path} error={request.error} retry={request.reload} /> : kind === 'servers' ? (
        <ServerDetails key={record.id} record={record} title={title} canRecordMaintenance={edit.can && record.allowedActions?.edit === true && Boolean(fields?.edit.includes('notes'))} />
      ) : <DetailsBody key={record.id} kind={kind} record={record} />}
      <Outlet context={kind === 'servers' ? record?.id : undefined} />
    </RouteDrawer>
  );
}

function DetailsBody({ kind, record }: { readonly kind: InventoryKind; readonly record: InventoryRecord }) {
  const { t } = useTranslation();
  const sectionId = useId();
  const today = supportsExpiry(kind) ? inventoryExpiryBounds().today : undefined;
  const groups = detailGroups(kind, record);
  return (
    <div className='flex flex-col gap-6'>
      {groups.map(({ id, fields }) => (
        <section key={id} aria-labelledby={`${sectionId}-${id}`} className='flex flex-col gap-3 not-first:border-t not-first:pt-4'>
          <h3 id={`${sectionId}-${id}`} className='text-base font-medium'>{t(`inventory.editor.tabs.${id}`)}</h3>
          <DetailFields kind={kind} fields={fields} record={record} today={today} />
        </section>
      ))}
      <UpdatedAt value={record.updatedAt} />
    </div>
  );
}

const serverTabs = ['basic', 'access', 'billing', 'relations', 'config', 'maintenance', 'agent'] as const satisfies readonly (InventoryFieldGroupId | 'maintenance')[];
type ServerTab = (typeof serverTabs)[number];

function ServerDetails({ record, title, canRecordMaintenance }: {
  readonly record: InventoryRecord;
  readonly title: string;
  readonly canRecordMaintenance: boolean;
}) {
  const { t } = useTranslation();
  const related = useServerResourceAccess();
  const monitoringPage = useCan({ resource: { type: 'page', id: inventoryResource('servers') }, action: 'access' });
  const canViewMaintenance = Object.hasOwn(record, 'notes');
  const route = `/${inventoryRoutes.servers}/:id`;
  const maintenanceChild = useMatch(`${route}/maintenance`);
  const resourceChild = useMatch(`${route}/:resource/new`)?.params.resource;
  const childTab = maintenanceChild ? 'maintenance' : resourceChild === 'deployments' || resourceChild === 'dockers' ? 'relations' : undefined;
  const [selected, setSelected] = useState<ServerTab>(childTab ?? 'basic');
  // 子抽屉直接打开或通过浏览器前进时对齐其所属页签；关闭后保留选择。
  if (childTab && selected !== childTab) setSelected(childTab);

  const groups = detailGroups('servers', record);
  const tabs = serverTabs.flatMap((id) => {
    const group = groups.find((entry) => entry.id === id);
    const available = group || (id === 'basic' && record.updatedAt) ||
      (id === 'relations' && (related.deployments || related.dockers)) ||
      (id === 'maintenance' && canViewMaintenance) || id === 'agent';
    return available ? [{ id, fields: group?.fields }] : [];
  });
  const active = tabs.find(({ id }) => id === selected)?.id ?? tabs[0]?.id;
  const today = inventoryExpiryBounds().today;

  return (
    <Tabs value={active} onValueChange={setSelected} className='min-w-0 gap-4'>
      <TabsList aria-label={title} className='max-w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto'>
        {tabs.map(({ id }) => (
          <TabsTrigger key={id} value={id} type='button' className='h-auto min-h-8 max-w-full flex-none px-2.5 whitespace-normal wrap-anywhere'>
            {id === 'access' || id === 'maintenance' ? t(`inventory.servers.detailTabs.${id}`) : t(`inventory.editor.tabs.${id}`)}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map(({ id, fields }) => (
        <TabsContent key={id} value={id} keepMounted={id === 'agent'} className='flex flex-col gap-4'>
          {/* 保留一次性绑定码，但离开连接页签后暂停读取和刷新。 */}
          {id === 'agent' ? <AgentPanel serverId={record.id} section='connection' active={active === id} /> : null}
          {active === id ? <>
            {fields ? <DetailFields kind='servers' fields={fields} record={record} today={today} /> : null}
            {id === 'basic' ? <UpdatedAt value={record.updatedAt} /> : null}
            {id === 'relations' ? <ServerResources id={record.id} access={related} /> : null}
            {id === 'maintenance' ? <ServerMaintenance id={record.id} canViewMaintenance={canViewMaintenance} canEdit={canRecordMaintenance} /> : null}
            {id === 'agent' && monitoringPage.can ? (
              <div>
                <RecordLink className='text-sm' to={`/agents/monitoring?${new URLSearchParams({ server: record.id })}`}>
                  {t('inventory.servers.openMonitoring')}
                </RecordLink>
              </div>
            ) : null}
          </> : null}
        </TabsContent>
      ))}
    </Tabs>
  );
}

function detailGroups(kind: InventoryKind, record: InventoryRecord) {
  // 详情响应已经按记录的读取权限裁剪；不为未返回字段生成标签、值或关联请求。
  return groupInventoryFields(kind, inventory[kind].fields.filter(({ key }) => Object.hasOwn(record, key)));
}

function DetailFields({ kind, fields, record, today }: {
  readonly kind: InventoryKind;
  readonly fields: readonly InventoryField[];
  readonly record: InventoryRecord;
  readonly today?: string;
}) {
  const { t } = useTranslation();
  return <dl className='flex flex-col gap-3 text-sm'>
    {fields.map((field) => {
      const value = record[field.key];
      const hasAgentDisks = kind === 'servers' && field.key === 'agentNotes' && typeof value === 'string' && value.includes('\n\n');
      return <div key={field.key} className={fieldRowClass}>
        <dt className='font-medium text-muted-foreground'>
          {kind === 'providers' && field.key === 'logoUrl' ? t('inventory.providerLogo.detailLabel') : t(`inventory.fields.${kind}.${field.key}`)}
        </dt>
        <dd className='min-w-0 whitespace-pre-wrap wrap-anywhere'>
          <DetailFieldValue kind={kind} field={field} value={value} today={today} />
          {hasAgentDisks ? <p className='mt-1 text-muted-foreground'>{t('inventory.agentDiskNotesHint')}</p> : null}
        </dd>
      </div>;
    })}
  </dl>;
}

function UpdatedAt({ value }: { readonly value?: string }) {
  const { t } = useTranslation();
  return value ? <dl className='text-sm not-first:border-t not-first:pt-4'>
    <div className={fieldRowClass}>
      <dt className='font-medium text-muted-foreground'>{t('inventory.updatedAt')}</dt>
      <dd><InventoryValue value={value} /></dd>
    </div>
  </dl> : null;
}

const fieldRowClass = 'grid gap-1 sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-x-4';

function DetailFieldValue({ kind, field, value, today }: {
  readonly kind: InventoryKind;
  readonly field: InventoryField;
  readonly value: unknown;
  readonly today?: string;
}) {
  if (kind === 'providers' && field.key === 'logoUrl') return <ProviderLogoValue field={field} value={value} />;
  if (today && field.key === 'expiresAt') return <InventoryExpiryValue field={field} value={value} today={today} />;
  if (field.type === 'relation') return <RelatedValue kind={kind} field={field} value={value} />;
  return <InventoryValue field={field} value={value} link />;
}

function ProviderLogoValue({ field, value }: { readonly field: InventoryField; readonly value: unknown }) {
  const { t } = useTranslation();
  const source = providerLogoSource(value);
  if (!source) return t('inventory.emptyValue');
  return (
    <div className='flex min-w-0 flex-wrap items-center gap-2'>
      <ProviderLogoImage key={source} src={source} previewLabel={t('inventory.providerLogo.preview')} />
      {!isProviderLogoThumbnail(source) ? <InventoryValue field={field} value={source} link /> : null}
    </div>
  );
}

function RelatedValue({ kind, field, value }: { readonly kind: InventoryKind; readonly field: InventoryField; readonly value: unknown }) {
  const { t } = useTranslation();
  const ids = selectedIds(value);
  const request = useChoiceLabels(kind, field.key, ids);
  const target = field.target;
  const page = useCan({ resource: { type: 'page', id: inventoryResource(target && target !== 'users' ? target : kind) }, action: 'access' }, { enabled: Boolean(target && target !== 'users' && ids.length) });
  if (ids.length && (request.loading || request.error)) return <ReadFeedback identity={`choice:${kind}:${field.key}`} error={request.error} retry={request.reload} />;
  const choices = request.data?.data;
  if (!choices?.length) return t('inventory.emptyValue');
  return <ul className='flex flex-wrap gap-x-3 gap-y-1'>
    {choices.map(({ id, label }) => <li key={id}>
      {page.can && target && target !== 'users' ? <RecordLink to={`/${inventoryRoutes[target]}/${encodeURIComponent(id)}`}>{label}</RecordLink> : label}
    </li>)}
  </ul>;
}
