import { ApiClientError, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useOutletContext } from 'react-router';
import { RouteDialog } from '#components/route-dialog';
import { announceDataChange } from '#hooks/use-data-changes';
import type { InventoryKind } from '../../../shared/inventory.js';
import { AccessFeedback, OperationDialog, OverlayCancel, useInventoryMutation } from './feedback.js';
import type { InventoryOutlet } from './index.js';
import { inventoryPath, recordName, useInventoryAccess, useInventoryRoute, type InventoryRecord } from './model.js';

export default function InventoryBatchRemove() {
  const { kind } = useInventoryRoute();
  const { t } = useTranslation();
  const view = useInventoryAccess(kind, 'view');
  const access = useInventoryAccess(kind, 'delete');
  const context = useOutletContext<InventoryOutlet | undefined>();
  const records = context?.selected.filter((row) => row.allowedActions?.delete) ?? [];
  const title = t('inventory.batchRemove.title');
  if (context && records.length && view.can && access.can) {
    return <RemoveSelection kind={kind} title={title} records={records} clear={context.clearSelection} />;
  }
  return (
    <RouteDialog title={title} footer={<OverlayCancel />} className='sm:max-w-md'>
      {!view.can ? <AccessFeedback access={view} /> : !access.can ? <AccessFeedback access={access} /> : (
        <p>{t('inventory.batchRemove.noSelection')}</p>
      )}
    </RouteDialog>
  );
}

function RemoveSelection({ kind, title, records, clear }: {
  readonly kind: InventoryKind;
  readonly title: string;
  readonly records: readonly InventoryRecord[];
  readonly clear: () => void;
}) {
  const { t } = useTranslation();
  const toaster = useToaster();
  const ids = records.map(({ id }) => id).sort();
  const path = `${inventoryPath(kind)}/batchRemove`;
  const mutation = useInventoryMutation(`${path}:${ids.join(',')}`, path);

  async function save() {
    const response = await mutation.run<{ data: { count: number } }, { ids: string[] }>({ ids });
    if (!response) return false;
    const scopes = ids.map((id) => inventoryPath(kind, id));
    announceDataChange({ scopes, results: Object.fromEntries(scopes.map((scope) => [scope, null])) });
    clear();
    toaster.show({ type: 'success', title: t('inventory.batchRemove.saved', { count: response.data.count }) });
    return true;
  }

  const referenced = mutation.error instanceof ApiClientError && mutation.error.reason === 'INVENTORY_REFERENCED';
  const unnamed = t('inventory.unnamed');
  return (
    <OperationDialog
      title={title}
      description={t('inventory.batchRemove.description', { count: ids.length })}
      destructive
      action={t('inventory.actions.delete.title')}
      mutation={mutation}
      errorContent={referenced ? t('inventory.batchRemove.referenced') : undefined}
      form={{}}
      onSave={save}
      className='sm:max-w-md'
    >
      <ul className='list-disc space-y-1 ps-5 wrap-anywhere'>
        {records.map((record) => <li key={record.id}>{recordName(kind, record, unnamed)}</li>)}
      </ul>
    </OperationDialog>
  );
}
