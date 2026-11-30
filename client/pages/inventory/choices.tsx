import { useTranslation } from '@nocobase/i18n/client';
import { ChevronDown, X } from 'lucide-react';
import { useState } from 'react';
import { DataTableSearch } from '#components/data-table';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from '#components/ui/popover';
import { useListData } from '#hooks/use-list-data';
import type { InventoryKind } from '../../../shared/inventory.js';
import { ReadFeedback } from './feedback.js';
import { inventoryPath, maxSearchLength, type ChoiceList } from './model.js';

interface RelationPickerProps {
  readonly kind: InventoryKind;
  readonly field: string;
  readonly id?: string;
  readonly label: string;
  readonly values: readonly string[];
  readonly required?: boolean;
  readonly onChange: (values: string[]) => void;
  readonly placeholder?: string;
  readonly multiple?: boolean;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly includeDisabled?: boolean;
}

export function useChoiceLabels(kind: InventoryKind, field: string, ids: readonly string[]) {
  const params = new URLSearchParams({ ids: [...new Set(ids)].sort().join(',') });
  const path = `${inventoryPath(kind)}/choices/${encodeURIComponent(field)}?${params}`;
  return useListData<ChoiceList>(path, { active: ids.length > 0, scopes: [inventoryPath(kind)] });
}

export function RelationPicker({ kind, field, id, label, values, onChange, multiple, placeholder, disabled, invalid, required, includeDisabled }: RelationPickerProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const resolved = useChoiceLabels(kind, field, values);
  const labels = new Map(resolved.data?.data.map((entry) => [entry.id, entry.label]));
  const display = values.map((value) => labels.get(value) ?? t(resolved.loading ? 'status.loading' : 'inventory.unavailableChoice')).join(', ');
  return (
    <div className='flex min-w-0 items-center gap-2'>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger render={<Button type='button' id={id} data-field-path={field} variant='outline' disabled={disabled} aria-label={label} aria-invalid={invalid || undefined} className='min-w-0 flex-1 justify-between font-normal' />}>
          <span className='truncate'>{display || placeholder || t(multiple ? 'inventory.choose' : 'inventory.chooseOne')}</span><ChevronDown aria-hidden='true' />
        </PopoverTrigger>
        {open ? (
          <PopoverContent align='start' className='max-w-(--available-width)'>
            <PopoverTitle>{label}</PopoverTitle>
            <ChoiceOptions kind={kind} field={field} values={values} multiple={multiple} includeDisabled={includeDisabled} onChoose={(value) => {
              if (!multiple) {
                onChange([value]);
                setOpen(false);
              } else {
                onChange(values.includes(value) ? values.filter((id) => id !== value) : [...values, value]);
              }
            }} />
          </PopoverContent>
        ) : null}
      </Popover>
      {values.length && !required ? <Button type='button' aria-label={t('inventory.clearChoice', { label })} size='icon' variant='ghost' disabled={disabled} onClick={() => onChange([])}><X aria-hidden='true' /></Button> : null}
    </div>
  );
}

function ChoiceOptions({ kind, field, values, multiple, includeDisabled, onChoose }: Pick<RelationPickerProps, 'kind' | 'field' | 'values' | 'multiple' | 'includeDisabled'> & { readonly onChoose: (value: string) => void }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState({ q: '', page: 1 });
  const { q, page } = search;
  const params = new URLSearchParams({ q, page: String(page) });
  if (includeDisabled) params.set('includeDisabled', 'true');
  const path = `${inventoryPath(kind)}/choices/${encodeURIComponent(field)}?${params}`;
  const request = useListData<ChoiceList>(path, { scopes: [inventoryPath(kind)] });
  const choices = request.data?.data ?? [];
  const hasNext = page * 25 < (request.data?.meta.total ?? 0);
  return (
    <>
      <DataTableSearch value={q} label={t('inventory.choiceSearch')} onSearch={(value) => setSearch({ q: value.slice(0, maxSearchLength), page: 1 })} />
      {request.error || !request.data ? <ReadFeedback error={request.error} retry={request.reload} identity={path} /> : (
        <div className='flex max-h-56 flex-col gap-1 overflow-auto'>
          {choices.map((choice) => multiple ? (
            <label key={choice.id} className='flex min-h-8 items-center gap-3 rounded-sm px-2 hover:bg-accent'>
              <Checkbox aria-label={choice.label} checked={values.includes(choice.id)} onCheckedChange={() => onChoose(choice.id)} />
              <span className='wrap-anywhere'>{choice.label}</span>
            </label>
          ) : (
            <Button key={choice.id} type='button' variant={values.includes(choice.id) ? 'secondary' : 'ghost'} className='h-auto min-h-8 justify-start text-left whitespace-normal wrap-anywhere' onClick={() => onChoose(choice.id)}>{choice.label}</Button>
          ))}
          {!choices.length ? <p className='p-2 text-muted-foreground'>{t('inventory.noChoices')}</p> : null}
        </div>
      )}
      {page > 1 || hasNext ? (
        <div className='flex justify-between gap-2'>
          <Button type='button' size='sm' variant='outline' disabled={page <= 1 || request.loading} onClick={() => setSearch({ q, page: page - 1 })}>{t('dataTable.previousPage')}</Button>
          <Button type='button' size='sm' variant='outline' disabled={!hasNext || request.loading} onClick={() => setSearch({ q, page: page + 1 })}>{t('dataTable.nextPage')}</Button>
        </div>
      ) : null}
    </>
  );
}
