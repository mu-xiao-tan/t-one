import { useTranslation } from '@nocobase/i18n/client';
import { useId, type ReactNode } from 'react';
import { DatePicker } from '#components/date-picker';
import { Field, FieldDescription, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { Textarea } from '#components/ui/textarea';
import type { InventoryField, InventoryKind } from '../../../shared/inventory.js';
import { ProviderLogoField } from './provider-logo-field.js';
import { RelationPicker } from './choices.js';
import { dateFromWire, dateToWire, selectedIds, type DraftValue } from './model.js';

interface InventoryInputProps {
  readonly kind: InventoryKind;
  readonly field: InventoryField;
  readonly value?: DraftValue;
  readonly onChange: (value: DraftValue) => void;
  readonly disabled?: boolean;
  readonly error?: string;
  readonly required?: boolean;
  readonly onLogoCropChange?: (active: boolean) => void;
  readonly children?: ReactNode;
}

export function InventoryInput({ kind, field, value, onChange, disabled, error, required = field.required, children, onLogoCropChange }: InventoryInputProps) {
  const { t } = useTranslation();
  const id = useId();
  const label = t(`inventory.fields.${kind}.${field.key}`);
  const hint = field.key === 'agentInventorySync' ? 'agentInventorySyncHint'
    : field.key === 'notes' || field.key === 'account' ? 'notesHint' : field.type === 'ips' ? 'ipsHint' : field.key === 'command' || field.key === 'compose' ? 'dockerHint' : undefined;
  const text = typeof value === 'string' ? value : '';
  if (kind === 'providers' && field.key === 'logoUrl' && onLogoCropChange) {
    return <ProviderLogoField id={id} label={label} value={text} disabled={disabled} error={error} onChange={onChange} onCropChange={onLogoCropChange} />;
  }
  const props = {
    id, name: field.key, disabled, value: text,
    'aria-invalid': Boolean(error) || undefined,
    'aria-describedby': hint ? `${id}-hint` : undefined,
    'aria-required': required || undefined,
  };
  let input: ReactNode;
  switch (field.type) {
    case 'relation':
      input = <RelationPicker kind={kind} field={field.key} id={id} label={label} values={selectedIds(value)} multiple={field.multiple} disabled={disabled} invalid={Boolean(error)} required={required} onChange={(values) => onChange(field.multiple ? values : values[0] ?? '')} />;
      break;
    case 'date':
      input = <DatePicker id={id} value={dateFromWire(value)} disabled={disabled} clearable={!required} onChange={(date) => onChange(date ? dateToWire(date) : '')} />;
      break;
    case 'boolean':
      input = (
        <Select value={value === true ? 'yes' : 'no'} disabled={disabled} onValueChange={(choice) => onChange(choice === 'yes')}>
          <SelectTrigger className='w-full' id={id} data-field-path={field.key} aria-describedby={props['aria-describedby']}><SelectValue>{value === true ? t('inventory.yes') : t('inventory.no')}</SelectValue></SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            <SelectItem value='yes'>{t('inventory.yes')}</SelectItem>
            <SelectItem value='no'>{t('inventory.no')}</SelectItem>
          </SelectContent>
        </Select>
      );
      break;
    case 'ips':
    case 'multiline':
      input = <Textarea {...props} rows={field.key === 'compose' || field.key === 'command' ? 5 : 3} onChange={(event) => onChange(event.target.value)} />;
      break;
    case 'integer':
    case 'number':
      input = <Input {...props} value={text === 'NaN' ? '' : text} type='number' min={0}
        inputMode={field.type === 'integer' ? 'numeric' : 'decimal'}
        step={field.type === 'integer' ? 1 : field.key === 'price' ? 0.01 : 'any'}
        // 浏览器会把尚未输完的非法数字报告为空；不能把它当作主动清空保存。
        onChange={(event) => onChange(event.target.validity.badInput ? 'NaN' : event.target.value)} />;
      break;
    default:
      input = <Input {...props} type={field.type === 'url' ? 'url' : 'text'} onChange={(event) => onChange(event.target.value)} />;
  }
  return (
    <Field data-invalid={Boolean(error) || undefined}>
      <FieldLabel htmlFor={id}>{label}{required ? <span aria-hidden='true'>*</span> : null}</FieldLabel>
      {children}
      {input}
      {hint ? <FieldDescription id={`${id}-hint`}>{t(`inventory.${hint}`)}</FieldDescription> : null}
      {error ? <FieldError>{error}</FieldError> : null}
    </Field>
  );
}
