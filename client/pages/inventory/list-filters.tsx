import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { SlidersHorizontal } from 'lucide-react';
import { useId, useState } from 'react';
import { DatePicker } from '#components/date-picker';
import { Button } from '#components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '#components/ui/dialog';
import { Field, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { inventory, type InventoryKind } from '../../../shared/inventory.js';
import { RelationPicker } from './choices.js';
import { dateFromWire, dateToWire, filterFields, maxFilterTextLength, type InventoryFilters } from './model.js';

interface FilterProps {
  readonly kind: InventoryKind;
  readonly filters: InventoryFilters;
  readonly allowed?: readonly string[];
  readonly onApply: (values: Readonly<Record<string, string | undefined>>) => void;
}

export function InventoryListFilters({ kind, filters, allowed, onApply }: FilterProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const assignees = useCan({ resource: { type: 'composite', id: 'infraBook.assignees' }, action: 'view' });
  const fields = filterFields(kind).filter(({ key, field, alternateField, type }) => {
    if (type === 'linkedRelation') {
      return Boolean(filters.providerId && (allowed?.includes(field) || (alternateField && allowed?.includes(alternateField))));
    }
    return allowed?.includes(field) && (key !== 'ownerId' || assignees.can);
  });
  const count = fields.filter(({ key }) => Object.hasOwn(filters, key)).length;
  if (!fields.length) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type='button' variant='outline' />}>
        <SlidersHorizontal aria-hidden='true' />
        {t('inventory.filter.advanced')}
        {count > 0 ? <span className='rounded-sm bg-muted px-1 tabular-nums'>{count}</span> : null}
      </DialogTrigger>
      <DialogContent>
        <DialogHeader><DialogTitle>{t('inventory.filter.advanced')}</DialogTitle></DialogHeader>
        {open ? <FilterForm kind={kind} fields={fields} filters={filters} onApply={(values) => {
          onApply(values);
          setOpen(false);
        }} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function FilterForm({ kind, fields, filters, onApply }: Pick<FilterProps, 'kind' | 'filters' | 'onApply'> & {
  readonly fields: ReturnType<typeof filterFields>;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [draft, setDraft] = useState<Readonly<Record<string, string | undefined>>>(filters);
  const invalidRange = Boolean(draft.expiresFrom && draft.expiresTo && draft.expiresFrom > draft.expiresTo);
  return (
    <>
      <form id={formId} className='grid grid-cols-2 gap-3' onSubmit={(event) => {
        event.preventDefault();
        if (!invalidRange) onApply(Object.fromEntries(fields.map(({ key }) => [key, draft[key]?.trim() || undefined])));
      }}>
        {fields.map((definition) => <FilterInput key={definition.key} kind={kind} definition={definition} value={draft[definition.key] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, [definition.key]: value }))} />)}
        {invalidRange ? <FieldError className='col-span-2' role='alert'>{t('inventory.filter.invalidRange')}</FieldError> : null}
      </form>
      <DialogFooter>
        <Button type='button' variant='ghost' onClick={() => setDraft({})}>{t('inventory.filter.reset')}</Button>
        <DialogClose render={<Button type='button' variant='outline' />}>{t('settings.cancel')}</DialogClose>
        <Button type='submit' form={formId} disabled={invalidRange}>{t('inventory.filter.apply')}</Button>
      </DialogFooter>
    </>
  );
}

function FilterInput({ kind, definition: { key, field, type }, value, onChange }: {
  readonly kind: InventoryKind;
  readonly definition: ReturnType<typeof filterFields>[number];
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  if (type === 'linkedRelation') {
    return (
      <Field className='col-span-2'>
        <FieldLabel id={`${id}-label`} htmlFor={id}>{t('inventory.filter.providerId')}</FieldLabel>
        <Button id={id} type='button' variant='outline' disabled={!value} onClick={() => onChange('')} aria-describedby={`${id}-label`}>
          {t(value ? 'inventory.batch.clear' : 'inventory.filter.any')}
        </Button>
      </Field>
    );
  }
  const label = type === 'expiry' || type === 'date' ? t(`inventory.filter.${key}`) : t(`inventory.fields.${kind}.${field}`);
  const options = type === 'expiry' ? {
    any: t('inventory.filter.any'), expired: t('inventory.filter.expired'), today: t('inventory.filter.today'), upcoming: t('inventory.filter.upcoming'),
  } : { any: t('inventory.filter.any'), true: t('inventory.enabled'), false: t('inventory.disabled') };
  return (
    <Field className={type === 'date' ? 'min-w-0' : 'col-span-2'}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      {type === 'relation' ? (
        <RelationPicker id={id} kind={kind} field={field} values={value ? [value] : []} label={label} placeholder={t('inventory.filter.any')}
          includeDisabled={inventory[kind].fields.some((entry) => entry.key === field && entry.target === 'providers')}
          onChange={(ids) => onChange(ids[0] ?? '')} />
      ) : type === 'date' ? (
        <DatePicker id={id} value={dateFromWire(value)} clearable onChange={(date) => onChange(date ? dateToWire(date) : '')} />
      ) : type === 'text' ? (
        <Input id={id} value={value} maxLength={maxFilterTextLength} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <Select value={value || 'any'} items={options} onValueChange={(next) => onChange(next && next !== 'any' ? next : '')}>
          <SelectTrigger id={id} className='w-full'><SelectValue /></SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            {Object.entries(options).map(([option, text]) => <SelectItem key={option} value={option}>{text}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
    </Field>
  );
}
