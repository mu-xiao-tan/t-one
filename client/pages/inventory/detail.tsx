import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId } from 'react';
import { Link, Outlet, useLocation } from 'react-router';
import { RouteDrawer } from '#components/route-drawer';
import { RecordLink } from '#components/record-link';
import { Button } from '#components/ui/button';
import { useListData } from '#hooks/use-list-data';
import { inventoryExpiryBounds } from '../../../shared/inventory-expiry.js';
import { inventory, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { isProviderLogoThumbnail, providerLogoSource } from '../../../shared/provider-logo-url.js';
import { AgentPanel } from '../host-agents/panel.js';
import { inventoryResource, inventoryRoutes, overlayTitle, supportsExpiry } from './catalog.js';
import { useChoiceLabels } from './choices.js';
import { InventoryExpiryValue } from './expiry.js';
import { groupInventoryFields } from './field-groups.js';
import { AccessFeedback, OverlayCancel, ReadFeedback } from './feedback.js';
import { inventoryPath, recordName, selectedIds, useInventoryAccess, useInventoryRoute, type InventoryDetail, type InventoryRecord } from './model.js';
import { InventoryRowActions, InventoryValue } from './values.js';
import { useInventoryFields } from './permissions.js';
import { ProviderLogoImage } from './provider-links.js';

export interface MaintenanceRecord {
  readonly id: string;
  readonly performedAt: string;
  readonly summary: string;
  readonly notes: string | null;
}
export type MaintenanceList = { readonly data: readonly MaintenanceRecord[] };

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
      {!view.can ? <AccessFeedback access={view} /> : record ? <DetailsBody key={record.id} kind={kind} record={record} canEdit={edit.can && record.allowedActions?.edit === true && Boolean(fields?.edit.includes('notes'))} /> :
        <ReadFeedback identity={path} error={request.error} retry={request.reload} />}
      <Outlet />
    </RouteDrawer>
  );
}

function DetailsBody({ kind, record, canEdit }: { readonly kind: InventoryKind; readonly record: InventoryRecord; readonly canEdit: boolean }) {
  const { t } = useTranslation();
  const sectionId = useId();
  const today = supportsExpiry(kind) ? inventoryExpiryBounds().today : undefined;
  // 详情响应已经按记录的读取权限裁剪；不为未返回字段生成标签、值或关联请求。
  const groups = groupInventoryFields(kind, inventory[kind].fields.filter(({ key }) => Object.hasOwn(record, key)));
  return (
    <div className='flex flex-col gap-6'>
      {groups.map(({ id, fields }) => (
        <section key={id} aria-labelledby={`${sectionId}-${id}`} className='flex flex-col gap-3 not-first:border-t not-first:pt-4'>
          <h3 id={`${sectionId}-${id}`} className='text-base font-medium'>{t(`inventory.editor.tabs.${id}`)}</h3>
          <dl className='flex flex-col gap-3 text-sm'>
            {fields.map((field) => (
              <div key={field.key} className={fieldRowClass}>
                <dt className='font-medium text-muted-foreground'>
                  {kind === 'providers' && field.key === 'logoUrl' ? t('inventory.providerLogo.detailLabel') : t(`inventory.fields.${kind}.${field.key}`)}
                </dt>
                <dd className='min-w-0 whitespace-pre-wrap wrap-anywhere'>
                  <DetailFieldValue kind={kind} field={field} value={record[field.key]} today={today} />
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {record.updatedAt ? <dl className='text-sm not-first:border-t not-first:pt-4'>
        <div className={fieldRowClass}>
          <dt className='font-medium text-muted-foreground'>{t('inventory.updatedAt')}</dt>
          <dd><InventoryValue value={record.updatedAt} /></dd>
        </div>
      </dl> : null}
      {kind === 'servers' ? <ServerDetails id={record.id} canViewMaintenance={Object.hasOwn(record, 'notes')} canEdit={canEdit} /> : null}
      {kind === 'servers' ? <AgentPanel serverId={record.id} /> : null}
    </div>
  );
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

const maintenanceDate: InventoryField = { key: 'performedAt', label: ['Date performed', '维护日期'], type: 'date' };

function ServerDetails({ id, canViewMaintenance, canEdit }: { readonly id: string; readonly canViewMaintenance: boolean; readonly canEdit: boolean }) {
  const { t } = useTranslation();
  const { search } = useLocation();
  const path = `${inventoryPath('servers', id)}/maintenance`;
  const request = useListData<MaintenanceList>(path, { active: canViewMaintenance, scopes: [path] });
  const deployments = useRelatedListAccess('deployments');
  const dockers = useRelatedListAccess('dockers');
  const serverFilter = `?${new URLSearchParams({ serverId: id })}`;
  return (
    <>
      {deployments || dockers ? <section className='flex flex-col gap-2 border-t pt-4'>
        <h3 className='text-base font-medium'>{t('inventory.related')}</h3>
        <div className='flex flex-wrap gap-2'>
          {deployments ? <Button variant='outline' nativeButton={false} render={<Link to={{ pathname: '/deployments', search: serverFilter }} />}>{t('inventory.deployments.title')}</Button> : null}
          {dockers ? <Button variant='outline' nativeButton={false} render={<Link to={{ pathname: '/dockers', search: serverFilter }} />}>{t('inventory.dockers.title')}</Button> : null}
        </div>
      </section> : null}
      {canViewMaintenance ? <section className='flex flex-col gap-3 border-t pt-4'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <h3 className='text-base font-medium'>{t('inventory.maintenance.title')}</h3>
          {canEdit ? <Button variant='outline' nativeButton={false} render={<Link to={{ pathname: 'maintenance', search }} />}>{t('inventory.maintenance.add')}</Button> : null}
        </div>
        {request.error || !request.data ? <ReadFeedback identity={path} error={request.error} retry={request.reload} /> : request.data.data.length ? (
          <ul className='divide-y rounded-md border text-sm'>
            {request.data.data.map((entry) => <li key={entry.id} className='flex flex-col gap-1 p-3'>
              <time dateTime={entry.performedAt} className='text-muted-foreground'><InventoryValue field={maintenanceDate} value={entry.performedAt} /></time>
              <p className='font-medium whitespace-pre-wrap wrap-anywhere'>{entry.summary}</p>
              {entry.notes ? <p className='whitespace-pre-wrap wrap-anywhere'>{entry.notes}</p> : null}
            </li>)}
          </ul>
        ) : <p className='text-sm text-muted-foreground'>{t('inventory.maintenance.empty')}</p>}
      </section> : null}
    </>
  );
}

function useRelatedListAccess(kind: InventoryKind) {
  const page = useCan({ resource: { type: 'page', id: inventoryResource(kind) }, action: 'access' });
  const view = useInventoryAccess(kind, 'view');
  return page.can && view.can;
}
