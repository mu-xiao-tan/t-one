import { useTranslation } from '@nocobase/i18n/client';
import { Link, useLocation } from 'react-router';
import { RecordLink } from '#components/record-link';
import { RowActions } from '#components/row-actions';
import { StatusBadge } from '#components/status-badge';
import { inventory, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { inventoryRoutes, supportsExpiry } from './catalog.js';
import { dateFromWire, recordName, safeWebsite, selectedIds, type InventoryRecord } from './model.js';

export function InventoryValue({ field, value, labels, link = false }: {
  readonly field?: InventoryField; readonly value: unknown; readonly labels?: ReadonlyMap<string, string>; readonly link?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const kind = field?.type;
  let content: string | undefined;
  if (kind === 'relation') {
    content = selectedIds(value).map((id) => labels?.get(id)).filter(Boolean).join(', ');
  } else if (kind === 'boolean' && typeof value === 'boolean') {
    return <StatusBadge size='sm' tone={value ? 'success' : 'neutral'}>{field?.key === 'enabled' ? t(value ? 'inventory.enabled' : 'inventory.disabled') : t(value ? 'inventory.yes' : 'inventory.no')}</StatusBadge>;
  } else if (kind === 'date' || (!field && typeof value === 'string')) {
    const date = kind === 'date' ? dateFromWire(value) : new Date(String(value));
    if (date && Number.isFinite(date.getTime())) content = kind === 'date' ? date.toLocaleDateString(i18n.language) : date.toLocaleString(i18n.language, { dateStyle: 'short', timeStyle: 'short' });
  } else if (typeof value === 'number') {
    content = value.toLocaleString(i18n.language, { maximumFractionDigits: 10 });
  } else if (Array.isArray(value)) {
    content = value.join(', ');
  } else if (typeof value === 'string') {
    content = value;
  }
  if (link && kind === 'url' && content && safeWebsite(content)) {
    return <a className='text-primary underline underline-offset-4 wrap-anywhere' href={content} target='_blank' rel='noreferrer'>{content}</a>;
  }
  return content || t('inventory.emptyValue');
}

export function InventoryRecordLink({ kind, record, search }: { readonly kind: InventoryKind; readonly record: InventoryRecord; readonly search: string }) {
  const { t } = useTranslation();
  return (
    <RecordLink to={{ pathname: `/${inventoryRoutes[kind]}/${encodeURIComponent(record.id)}`, search }} className='wrap-anywhere'>
      {recordName(kind, record, t('inventory.unnamed'))}
    </RecordLink>
  );
}

export function InventoryRowActions({ kind, record, canEdit, canDelete, allowedFields, detail = false }: {
  readonly kind: InventoryKind; readonly record: InventoryRecord; readonly canEdit: boolean; readonly canDelete: boolean;
  readonly allowedFields?: readonly string[]; readonly detail?: boolean;
}) {
  const { t } = useTranslation();
  const { search } = useLocation();
  const root = `/${inventoryRoutes[kind]}`;
  const id = encodeURIComponent(record.id);
  const edit = canEdit && record.allowedActions?.edit;
  const remove = canDelete && record.allowedActions?.delete;
  const hasExpiry = dateFromWire(record.expiresAt) !== undefined;
  return <RowActions label={t('inventory.rowActionsFor', { name: recordName(kind, record, t('inventory.unnamed')) })} actions={[
    edit && { key: 'edit', label: t('inventory.actions.edit.title'), render: <Link to={{ pathname: detail ? `${root}/${id}/edit` : `${root}/edit/${id}`, search }} /> },
    edit && supportsExpiry(kind) && hasExpiry && allowedFields?.includes('expiresAt') && { key: 'renew', label: t('inventory.renew.title'), render: <Link to={{ pathname: `${root}/renew/${id}`, search }} /> },
    edit && kind === 'servers' && allowedFields?.includes('notes') && { key: 'maintenance', label: t('inventory.maintenance.title'), render: <Link to={{ pathname: `${root}/${id}/maintenance`, search }} /> },
    remove && { key: 'delete', label: t('inventory.actions.delete.title'), destructive: true, render: <Link to={{ pathname: `${root}/remove/${id}`, search }} /> },
  ]} />;
}

export function visibleSummary(kind: InventoryKind, keys: readonly string[]) {
  const fields = inventory[kind].fields;
  return keys.flatMap((key) => {
    const field = fields.find((entry) => entry.key === key);
    return field ? [field] : [];
  });
}
