import { useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useState } from 'react';
import { useOutletContext } from 'react-router';
import { RouteDialog } from '#components/route-dialog';
import { Field } from '#components/ui/field';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { announceDataChange } from '#hooks/use-data-changes';
import { inventory, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { AccessFeedback, OperationDialog, OverlayCancel, ReadFeedback, useInventoryMutation } from './feedback.js';
import { InventoryInput } from './form-fields.js';
import type { InventoryOutlet } from './index.js';
import { clearField, fieldDraft, fieldError, fieldValue, inventoryPath, useInventoryAccess, useInventoryRoute, type DraftValue } from './model.js';
import { useInventoryFields } from './permissions.js';

type BatchMode = 'keep' | 'set' | 'clear';
type BatchChange = { readonly mode: 'set'; readonly value: DraftValue } | { readonly mode: 'clear' };
const blank: Readonly<Record<string, BatchChange>> = {};

export default function InventoryBatch() {
  const { kind } = useInventoryRoute();
  const { t } = useTranslation();
  const view = useInventoryAccess(kind, 'view');
  const access = useInventoryAccess(kind, 'batchEdit');
  const context = useOutletContext<InventoryOutlet | undefined>();
  const allowed = useInventoryFields();
  const selected = context?.selected.filter((row) => row.allowedActions?.batchEdit) ?? [];
  const title = t('inventory.batch.title');
  if (context && selected.length && view.can && access.can && allowed.fields) {
    const ids = selected.map(({ id }) => id).sort();
    const fields = inventory[kind].fields.filter(({ key }) => allowed.fields?.batchEdit.includes(key));
    if (fields.length) return <BatchForm key={`${kind}:${ids.join(',')}`} title={title} kind={kind} fields={fields} ids={ids} clear={context.clearSelection} />;
    return <RouteDialog title={title} footer={<OverlayCancel />}><p>{t('inventory.errors.noWritableFields')}</p></RouteDialog>;
  }
  return (
    <RouteDialog title={title} footer={<OverlayCancel />}>
      {!view.can ? <AccessFeedback access={view} /> : !access.can ? <AccessFeedback access={access} /> : selected.length && !allowed.fields ? <ReadFeedback error={allowed.error} retry={allowed.retry} /> : <p>{t('inventory.batch.noSelection')}</p>}
    </RouteDialog>
  );
}

function BatchForm({ kind, title, fields, ids, clear }: {
  readonly kind: InventoryKind; readonly title: string; readonly fields: readonly InventoryField[]; readonly ids: readonly string[]; readonly clear: () => void;
}) {
  const { t } = useTranslation();
  const toaster = useToaster();
  const [changes, setChanges] = useState(blank);
  const [attempted, setAttempted] = useState(false);
  const path = `${inventoryPath(kind)}/batch`;
  const mutation = useInventoryMutation(`${path}:${ids.join(',')}`, path);
  const errors = attempted ? Object.fromEntries(fields.flatMap((field) => {
    const change = changes[field.key];
    const error = change?.mode === 'set' ? fieldError(kind, field, change.value, true) : undefined;
    return error ? [[field.key, { message: t(`inventory.errors.${error.key}`, { count: error.count }) }]] : [];
  })) : {};

  function changeMode(field: InventoryField, mode: BatchMode) {
    setChanges((previous) => {
      const next = { ...previous };
      if (mode === 'keep') delete next[field.key];
      if (mode === 'clear') next[field.key] = { mode: 'clear' };
      if (mode === 'set') next[field.key] = { mode: 'set', value: fieldDraft(field, undefined) };
      return next;
    });
  }

  async function save() {
    const values = Object.fromEntries(fields.flatMap((field) => {
      const change = changes[field.key];
      if (!change) return [];
      return [[field.key, change.mode === 'clear' ? clearField(field) : fieldValue(field, change.value)]];
    }));
    const response = await mutation.run<{ data: { count: number } }, { ids: readonly string[]; values: Record<string, unknown> }>({ ids, values }, () => {
      setAttempted(true);
      return Object.keys(values).length > 0 && !fields.some((field) => {
        const change = changes[field.key];
        return change?.mode === 'set' && fieldError(kind, field, change.value, true);
      });
    });
    if (!response) return false;
    announceDataChange({ scopes: [inventoryPath(kind)] });
    toaster.show({ type: 'success', title: t('inventory.batch.saved', { count: response.data.count }) });
    clear();
    return true;
  }

  const disabled = mutation.busy || mutation.lockedInput;
  const noChanges = !Object.keys(changes).length;
  return (
    <OperationDialog title={title} description={t('inventory.batch.description', { count: ids.length })} mutation={mutation} onSave={save} disabled={noChanges} form={{ values: () => changes, savedValues: blank, validationErrors: errors }} className='sm:max-w-lg'>
      {noChanges ? <p className='text-sm text-muted-foreground'>{t('inventory.batch.noChanges')}</p> : null}
      {fields.map((field) => {
        const change = changes[field.key];
        const label = t(`inventory.fields.${kind}.${field.key}`);
        const modes: BatchMode[] = field.required || field.type === 'boolean' ? ['keep', 'set'] : ['keep', 'set', 'clear'];
        const mode = change?.mode ?? 'keep';
        const picker = (
          <Select<BatchMode> value={mode} disabled={disabled} onValueChange={(value) => { if (value) changeMode(field, value); }} items={Object.fromEntries(modes.map((value) => [value, t(`inventory.batch.${value}`)]))}>
            <SelectTrigger className='w-full' aria-label={t('inventory.batch.mode', { field: label })}><SelectValue /></SelectTrigger>
            <SelectContent alignItemWithTrigger={false}>
              {modes.map((value) => <SelectItem key={value} value={value}>{t(`inventory.batch.${value}`)}</SelectItem>)}
            </SelectContent>
          </Select>
        );
        return (
          <Field key={field.key}>
            {change?.mode !== 'set' ? <span className='text-sm font-medium'>{label}</span> : null}
            {picker}
            {change?.mode === 'set' ? <InventoryInput kind={kind} field={field} value={change.value} error={errors[field.key]?.message} required disabled={disabled} onChange={(value) => setChanges((previous) => ({ ...previous, [field.key]: { mode: 'set', value } }))} /> : null}
          </Field>
        );
      })}
    </OperationDialog>
  );
}
