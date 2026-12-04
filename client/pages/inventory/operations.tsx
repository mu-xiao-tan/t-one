import { ApiClientError, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { DatePicker } from '#components/date-picker';
import { RouteDialog } from '#components/route-dialog';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Field, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';
import { announceDataChange } from '#hooks/use-data-changes';
import { useListData } from '#hooks/use-list-data';
import type { InventoryKind } from '../../../shared/inventory.js';
import { maintenanceResults, type MaintenanceInput, type MaintenanceRecord, type MaintenanceResult } from '../../../shared/server-maintenance.js';
import { AccessFeedback, OperationDialog, OverlayCancel, ReadFeedback, useInventoryMutation } from './feedback.js';
import { dateFromWire, dateToWire, inventoryPath, recordName, renewedDate, useInventoryAccess, useInventoryRoute, type InventoryDetail, type InventoryRecord } from './model.js';
import { useInventoryFields } from './permissions.js';

export default function InventoryOperation() {
  const { kind, id, operation } = useInventoryRoute();
  return <RecordOperation key={`${kind}:${operation}:${id}`} kind={kind} id={id} operation={operation} />;
}

type Operation = 'remove' | 'renew' | 'maintenance';
function RecordOperation({ kind, id, operation }: { readonly kind: InventoryKind; readonly id?: string; readonly operation: Operation }) {
  const { t } = useTranslation();
  const view = useInventoryAccess(kind, 'view');
  const action = operation === 'remove' ? 'delete' : 'edit';
  const permission = useInventoryAccess(kind, action);
  const title = t(`inventory.${operation}.title`);
  const path = inventoryPath(kind, id);
  const request = useListData<InventoryDetail>(path, { active: Boolean(id) && permission.can && view.can });
  const allowed = useInventoryFields();
  const record = request.data?.data;
  if (view.can && permission.can && record?.allowedActions?.[action] && !request.error) {
    if (operation === 'remove') return <RemoveForm kind={kind} title={title} record={record} />;
    if (operation === 'maintenance' && kind === 'servers' && Object.hasOwn(record, 'notes') && allowed.fields?.edit.includes('notes')) return <MaintenanceForm title={title} record={record} />;
    if (operation === 'maintenance' || !allowed.fields?.edit.includes('expiresAt')) return <RouteDialog title={title} footer={<OverlayCancel />}>
      {allowed.fields ? <p>{t('inventory.errors.noWritableFields')}</p> : <ReadFeedback error={allowed.error} retry={allowed.retry} />}
    </RouteDialog>;
    const expiry = dateFromWire(record.expiresAt);
    if (expiry) return <RenewForm key={dateToWire(expiry)} kind={kind} title={title} record={record} expiry={expiry} reload={request.reload} refreshing={request.loading} />;
    return <RouteDialog title={title} footer={<OverlayCancel />}><p>{t('inventory.renew.noDate')}</p></RouteDialog>;
  }
  return (
    <RouteDialog title={title} footer={<OverlayCancel />}>
      {!view.can ? <AccessFeedback access={view} /> : !permission.can ? <AccessFeedback access={permission} /> :
        record && !request.error ? <Alert variant='destructive'><AlertDescription>{t('inventory.errors.forbidden')}</AlertDescription></Alert> :
          <ReadFeedback identity={path} error={request.error} retry={request.reload} />}
    </RouteDialog>
  );
}

function RemoveForm({ kind, record, title }: { readonly kind: InventoryKind; readonly record: InventoryRecord; readonly title: string }) {
  const { t } = useTranslation();
  const toaster = useToaster();
  const path = inventoryPath(kind, record.id);
  const mutation = useInventoryMutation(`${path}/remove`, `${path}/remove`);
  const name = recordName(kind, record, t('inventory.unnamed'));
  async function save() {
    const response = await mutation.run<{ data: { id: string } }, Record<string, never>>({});
    if (!response) return false;
    announceDataChange({ scopes: [path], results: { [path]: null } });
    toaster.show({ type: 'success', title: t('inventory.remove.saved', { name }) });
    return true;
  }
  const referenced = mutation.error instanceof ApiClientError && mutation.error.reason === 'INVENTORY_REFERENCED';
  return <OperationDialog title={title} description={t('inventory.remove.description', { name })} destructive action={t('inventory.actions.delete.title')} mutation={mutation} errorContent={referenced ? t('inventory.remove.referenced') : undefined} form={{}} onSave={save}>{null}</OperationDialog>;
}

function RenewForm({ kind, record, title, expiry, reload, refreshing }: {
  readonly kind: InventoryKind; readonly record: InventoryRecord; readonly title: string;
  readonly expiry: Date; readonly reload: () => void; readonly refreshing: boolean;
}) {
  const { t, i18n } = useTranslation();
  const toaster = useToaster();
  const [years, setYears] = useState('1');
  const [attempted, setAttempted] = useState(false);
  const id = useId();
  const expiryText = dateToWire(expiry);
  const recordPath = inventoryPath(kind, record.id);
  const path = `${recordPath}/renew`;
  const mutation = useInventoryMutation(path, path);
  const after = renewedDate(expiry, Number(years));
  const conflict = mutation.error instanceof ApiClientError && mutation.error.reason === 'INVENTORY_EXPIRY_CHANGED';
  const error = attempted && !after ? t('inventory.renew.yearsInvalid') : undefined;
  async function save() {
    if (conflict || refreshing) return false;
    const response = await mutation.run<InventoryDetail, { expectedExpiresAt: string; years: number }>({ expectedExpiresAt: expiryText, years: Number(years) }, () => {
      setAttempted(true);
      return after !== undefined;
    });
    if (!response) return false;
    announceDataChange({ scopes: [recordPath], results: { [recordPath]: response } });
    toaster.show({ type: 'success', title: t('inventory.renew.saved', { name: recordName(kind, record, t('inventory.unnamed')) }) });
    return true;
  }
  return (
    <OperationDialog title={title} description={t('inventory.renew.description')} action={t('inventory.renew.confirm')} mutation={mutation} onSave={save} disabled={conflict || refreshing} form={{
      values: () => years, savedValues: '1', validationErrors: error ? { years: { message: error } } : {},
    }} errorContent={conflict ? <div className='flex flex-wrap items-center gap-2'>{t('inventory.renew.conflict')} <Button type='button' size='sm' variant='outline' disabled={refreshing} onClick={reload}>{t('inventory.renew.reload')}</Button></div> : undefined}>
      <dl className='grid grid-cols-2 gap-2 text-sm'>
        <dt>{t('inventory.renew.current')}</dt><dd><time dateTime={expiryText}>{expiry.toLocaleDateString(i18n.language)}</time></dd>
        <dt>{t('inventory.renew.next')}</dt><dd>{after ? <time dateTime={dateToWire(after)}>{after.toLocaleDateString(i18n.language)}</time> : t('inventory.emptyValue')}</dd>
      </dl>
      <Field data-invalid={Boolean(error) || undefined}>
        <FieldLabel htmlFor={id}>{t('inventory.renew.years')}</FieldLabel>
        <Input id={id} name='years' type='number' inputMode='numeric' min={1} max={100} step={1} value={years} disabled={mutation.busy || mutation.lockedInput || refreshing} onChange={(event) => setYears(event.target.value)} />
        {error ? <FieldError>{error}</FieldError> : null}
      </Field>
    </OperationDialog>
  );
}

function MaintenanceForm({ record, title }: { readonly record: InventoryRecord; readonly title: string }) {
  const { t } = useTranslation();
  const toaster = useToaster();
  const id = useId();
  const [defaults] = useState(() => ({ performedAt: dateToWire(new Date()), summary: '', notes: '', result: null as MaintenanceResult | null }));
  const [draft, setDraft] = useState(defaults);
  const [attempted, setAttempted] = useState(false);
  const path = `${inventoryPath('servers', record.id)}/maintenance`;
  const mutation = useInventoryMutation(path, path);
  const date = dateFromWire(draft.performedAt);
  const summary = draft.summary.trim();
  const notes = draft.notes.trim();
  const summaryError = !summary ? t('inventory.errors.required') : summary.length > 1000 ? t('inventory.errors.textLength', { count: 1000 }) : undefined;
  const notesError = notes.length > 4000 ? t('inventory.errors.textLength', { count: 4000 }) : undefined;
  const resultItems = maintenanceResults.map((value) => ({ value, label: t(`inventory.maintenance.results.${value}`) }));
  const errors = attempted ? {
    ...(date ? {} : { performedAt: { message: t('inventory.errors.invalidDate') } }),
    ...(draft.result ? {} : { result: { message: t('inventory.errors.required') } }),
    ...(summaryError ? { summary: { message: summaryError } } : {}),
    ...(notesError ? { notes: { message: notesError } } : {}),
  } : {};
  async function save() {
    const snapshot = { performedAt: draft.performedAt, summary, notes: notes || null, result: draft.result };
    const response = await mutation.run<{ data: MaintenanceRecord }, Omit<MaintenanceInput, 'result'> & { result: MaintenanceResult | null }>(snapshot, () => {
      setAttempted(true);
      return Boolean(date && draft.result && !summaryError && !notesError);
    });
    if (!response) return false;
    announceDataChange({ scopes: [path] });
    toaster.show({ type: 'success', title: t('inventory.maintenance.saved') });
    return true;
  }
  const disabled = mutation.busy || mutation.lockedInput;
  return (
    <OperationDialog title={title} description={t('inventory.maintenance.description')} action={t('inventory.maintenance.add')} mutation={mutation} onSave={save} form={{ values: () => draft, savedValues: defaults, validationErrors: errors }}>
      <Field data-invalid={Boolean(errors.performedAt) || undefined}>
        <FieldLabel htmlFor={`${id}-date`}>{t('inventory.maintenance.performedAt')}</FieldLabel>
        <DatePicker id={`${id}-date`} value={date} disabled={disabled} onChange={(value) => setDraft((old) => ({ ...old, performedAt: value ? dateToWire(value) : '' }))} />
        {errors.performedAt ? <FieldError>{errors.performedAt.message}</FieldError> : null}
      </Field>
      <Field data-invalid={Boolean(errors.result) || undefined}>
        <FieldLabel htmlFor={`${id}-result`}>{t('inventory.maintenance.result')}</FieldLabel>
        <Select<MaintenanceResult> value={draft.result} items={resultItems} disabled={disabled} onValueChange={(result) => setDraft((old) => ({ ...old, result }))}>
          <SelectTrigger id={`${id}-result`} className='w-full' data-field-path='result' aria-required='true' aria-invalid={Boolean(errors.result)} aria-describedby={errors.result ? `${id}-result-error` : undefined}>
            <SelectValue placeholder={t('inventory.maintenance.selectResult')} />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {resultItems.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
          </SelectContent>
        </Select>
        {errors.result ? <FieldError id={`${id}-result-error`}>{errors.result.message}</FieldError> : null}
      </Field>
      <Field data-invalid={Boolean(errors.summary) || undefined}>
        <FieldLabel htmlFor={`${id}-summary`}>{t('inventory.maintenance.summary')}</FieldLabel>
        <Textarea id={`${id}-summary`} name='summary' aria-required='true' disabled={disabled} value={draft.summary} onChange={(event) => setDraft((old) => ({ ...old, summary: event.target.value }))} />
        {errors.summary ? <FieldError>{errors.summary.message}</FieldError> : null}
      </Field>
      <Field data-invalid={Boolean(errors.notes) || undefined}>
        <FieldLabel htmlFor={`${id}-notes`}>{t('inventory.maintenance.notes')}</FieldLabel>
        <Textarea id={`${id}-notes`} name='notes' disabled={disabled} value={draft.notes} onChange={(event) => setDraft((old) => ({ ...old, notes: event.target.value }))} />
        {errors.notes ? <FieldError>{errors.notes.message}</FieldError> : null}
      </Field>
    </OperationDialog>
  );
}
