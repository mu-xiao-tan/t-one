import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import { SlidersHorizontal } from 'lucide-react';
import { useId, useState } from 'react';
import { DatePicker } from '#components/date-picker';
import { Button } from '#components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '#components/ui/dialog';
import { Field, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import { inventory, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { inventoryConditionOperators, parseInventoryConditions } from '../../../shared/inventory-query.js';
import { RelationPicker } from './choices.js';
import { ConditionGroups, encodeConditionGroup, makeConditionGroup } from './condition-groups.js';
import { dateFromWire, dateToWire, filterFields, maxFilterTextLength, type FilterDefinition, type InventoryFilters } from './model.js';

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
  const conditionFields = inventory[kind].fields.filter((field) => allowed?.includes(field.key) && inventoryConditionOperators(field).length > 0);
  const count = fields.filter(({ key }) => Object.hasOwn(filters, key)).length + Number(Boolean(filters.conditions));
  if (!fields.length && !conditionFields.length && !filters.conditions) return null;
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type='button' variant='outline' />}>
        <SlidersHorizontal aria-hidden='true' />
        {t('inventory.filter.title')}
        {count > 0 ? <span className='rounded-sm bg-muted px-1 tabular-nums'>{count}</span> : null}
      </DialogTrigger>
      <DialogContent className='sm:max-w-2xl'>
        <DialogHeader>
          <DialogTitle>{t('inventory.filter.title')}</DialogTitle>
          <DialogDescription>{t('inventory.filter.help')}</DialogDescription>
        </DialogHeader>
        {open ? <FilterForm kind={kind} fields={fields} conditionFields={conditionFields} filters={filters} onApply={(values) => {
          onApply(values);
          setOpen(false);
        }} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function FilterForm({ kind, fields, conditionFields, filters, onApply }: Pick<FilterProps, 'kind' | 'filters' | 'onApply'> & {
  readonly fields: readonly FilterDefinition[];
  readonly conditionFields: readonly InventoryField[];
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [tab, setTab] = useState('basic');
  const [draft, setDraft] = useState<Readonly<Record<string, string | undefined>>>(filters);
  const [original] = useState(() => filters.conditions ? parseInventoryConditions(filters.conditions) : undefined);
  const [root, setRoot] = useState(() => makeConditionGroup(original));
  const [invalidLink, setInvalidLink] = useState(Boolean(filters.conditions && !original));
  const [submitted, setSubmitted] = useState(false);
  const invalidRange = Boolean(draft.expiresFrom && draft.expiresTo && draft.expiresFrom > draft.expiresTo);
  const encoded = root.children.length ? encodeConditionGroup(root, conditionFields) : undefined;
  const invalidConditions = invalidLink || Boolean(root.children.length && !encoded);
  return (
    <>
      <form id={formId} className='grid min-w-0 gap-3' onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(true);
        if (invalidRange || invalidConditions) {
          setTab(invalidRange ? 'basic' : 'advanced');
          return;
        }
        onApply({ ...Object.fromEntries(fields.map(({ key }) => [key, draft[key]?.trim() || undefined])), conditions: encoded });
      }}>
        <Tabs value={tab} onValueChange={setTab} className='min-w-0 gap-3'>
          <TabsList aria-label={t('inventory.filter.title')} className='w-full group-data-horizontal/tabs:h-9 sm:w-fit'>
            <TabsTrigger type='button' value='basic' className='px-3'>{t('inventory.filter.basic')}</TabsTrigger>
            <TabsTrigger type='button' value='advanced' className='px-3'>{t('inventory.filter.advanced')}</TabsTrigger>
          </TabsList>
          <TabsContent value='basic'>
            {fields.length ? <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
              {fields.map((definition) => <FilterInput key={definition.key} kind={kind} definition={definition} value={draft[definition.key] ?? ''} onChange={(value) => setDraft((current) => ({ ...current, [definition.key]: value }))} />)}
              {invalidRange ? <FieldError className='col-span-full' role='alert'>{t('inventory.filter.invalidRange')}</FieldError> : null}
            </div> : <p className='text-muted-foreground'>{t('inventory.filter.noFields')}</p>}
          </TabsContent>
          <TabsContent value='advanced' className='space-y-3'>
            {conditionFields.length || root.children.length ? <ConditionGroups kind={kind} group={root} fields={conditionFields} onChange={setRoot} /> : <p className='text-muted-foreground'>{t('inventory.filter.noFields')}</p>}
            {invalidLink || (submitted && invalidConditions) ? <FieldError role='alert'>{t('inventory.filter.invalidConditions')}</FieldError> : null}
          </TabsContent>
        </Tabs>
      </form>
      <DialogFooter>
        <Button type='button' variant='ghost' onClick={() => { setDraft({}); setRoot(makeConditionGroup()); setInvalidLink(false); setSubmitted(false); }}>{t('inventory.filter.reset')}</Button>
        <DialogClose render={<Button type='button' variant='outline' />}>{t('settings.cancel')}</DialogClose>
        <Button type='submit' form={formId}>{t('inventory.filter.apply')}</Button>
      </DialogFooter>
    </>
  );
}

function FilterInput({ kind, definition: { key, field, type }, value, onChange }: {
  readonly kind: InventoryKind;
  readonly definition: FilterDefinition;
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
    missing: t('inventory.expiry.missing'), ...(value === 'reminders' ? { reminders: t('inventory.expiry.reminders') } : {}),
  } : { any: t('inventory.filter.any'), true: t('inventory.enabled'), false: t('inventory.disabled') };
  return (
    <Field className={type === 'date' ? 'min-w-0' : 'col-span-full'}>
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
