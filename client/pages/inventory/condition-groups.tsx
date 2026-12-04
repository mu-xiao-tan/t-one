import { createUuid } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useId } from 'react';
import { DatePicker } from '#components/date-picker';
import { Button } from '#components/ui/button';
import { Field, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import type { InventoryField, InventoryKind } from '../../../shared/inventory.js';
import { inventoryConditionOperators, inventoryQueryLimits, parseInventoryConditions, type InventoryCondition, type InventoryConditionGroup } from '../../../shared/inventory-query.js';
import { RelationPicker } from './choices.js';
import { dateFromWire, dateToWire } from './model.js';

export interface ConditionGroupDraft {
  readonly id: string;
  readonly op: InventoryConditionGroup['op'];
  readonly children: readonly (ConditionGroupDraft | ConditionDraft)[];
}

interface ConditionDraft {
  readonly id: string;
  readonly field: string;
  readonly op: InventoryCondition['op'];
  readonly value: string | boolean | string[];
}

// eslint-disable-next-line react-refresh/only-export-components -- 筛选表单与条件组共用草稿模型。
export function makeConditionGroup(group?: InventoryConditionGroup): ConditionGroupDraft {
  return {
    id: createUuid(), op: group?.op ?? 'and', children: group?.conditions.map((node) => 'conditions' in node
      ? makeConditionGroup(node)
      : { ...node, id: createUuid(), value: typeof node.value === 'number' ? String(node.value) : node.value }) ?? [],
  };
}

// eslint-disable-next-line react-refresh/only-export-components -- 提交前校验条件树并生成 URL 参数。
export function encodeConditionGroup(root: ConditionGroupDraft, fields: readonly InventoryField[]): string | undefined {
  function valueOf(group: ConditionGroupDraft): unknown {
    return {
      op: group.op,
      conditions: group.children.map((node) => {
        if ('children' in node) return valueOf(node);
        const { field, op, value } = node;
        const definition = fields.find(({ key }) => key === field);
        if (!definition || !inventoryConditionOperators(definition).some((operator) => operator === op)) return null;
        if (definition.type === 'number' || definition.type === 'integer') {
          if (typeof value !== 'string' || !value.trim()) return null;
          const number = Number(value);
          if (!Number.isFinite(number) || (definition.type === 'integer' && !Number.isSafeInteger(number))) return null;
          return { field, op, value: number };
        }
        return { field, op, value };
      }),
    };
  }
  const group = parseInventoryConditions(JSON.stringify(valueOf(root)));
  return group ? JSON.stringify(group) : undefined;
}

function countNodes(node: ConditionGroupDraft | ConditionDraft): number {
  return 'children' in node ? 1 + node.children.reduce((sum, child) => sum + countNodes(child), 0) : 1;
}

interface GroupProps {
  readonly kind: InventoryKind;
  readonly group: ConditionGroupDraft;
  readonly fields: readonly InventoryField[];
  readonly onChange: (group: ConditionGroupDraft) => void;
}

export function ConditionGroups(props: GroupProps) {
  return <ConditionGroup {...props} depth={1} canAdd={countNodes(props.group) < inventoryQueryLimits.nodes} />;
}

function ConditionGroup({ kind, group, fields, depth, canAdd, onChange, onRemove }: GroupProps & {
  readonly depth: number;
  readonly canAdd: boolean;
  readonly onRemove?: () => void;
}) {
  const { t } = useTranslation();
  function updateChild(id: string, next?: ConditionGroupDraft | ConditionDraft) {
    onChange({ ...group, children: group.children.flatMap((child) => child.id === id ? (next ? [next] : []) : [child]) });
  }
  return (
    <fieldset className='grid min-w-0 gap-3 rounded-lg border px-2 py-2 sm:px-3'>
      <legend className='px-1 font-medium'>{t('inventory.filter.group')}</legend>
      <div className='flex flex-wrap justify-between gap-2'>
        <LabeledSelect label={t('inventory.filter.match')} value={group.op} items={{ and: t('inventory.filter.and'), or: t('inventory.filter.or') }}
          onChange={(op) => { if (op === 'and' || op === 'or') onChange({ ...group, op }); }} />
        {onRemove ? <Button type='button' size='sm' variant='ghost' onClick={onRemove}>{t('inventory.filter.removeGroup')}</Button> : null}
      </div>
      {group.children.map((node) => 'children' in node
        ? <ConditionGroup key={node.id} kind={kind} group={node} fields={fields} depth={depth + 1} canAdd={canAdd}
          onChange={(next) => updateChild(node.id, next)} onRemove={() => updateChild(node.id)} />
        : <ConditionRow key={node.id} kind={kind} condition={node} fields={fields} onChange={(next) => updateChild(node.id, next)} onRemove={() => updateChild(node.id)} />)}
      {fields.length ? <div className='flex flex-wrap gap-2'>
        <Button type='button' size='sm' variant='outline' disabled={!canAdd} onClick={() => {
          const first = fields[0];
          const op = inventoryConditionOperators(first)[0];
          if (op) onChange({ ...group, children: [...group.children, { id: createUuid(), field: first.key, op, value: op === 'is' ? true : '' }] });
        }}>{t('inventory.filter.addCondition')}</Button>
        {depth < inventoryQueryLimits.depth ? <Button type='button' size='sm' variant='outline' disabled={!canAdd}
          onClick={() => onChange({ ...group, children: [...group.children, makeConditionGroup()] })}>{t('inventory.filter.addGroup')}</Button> : null}
      </div> : null}
    </fieldset>
  );
}

function LabeledSelect({ id, label, value, items, onChange }: {
  readonly id?: string;
  readonly label: string;
  readonly value: string;
  readonly items: Readonly<Record<string, string>>;
  readonly onChange: (value: string) => void;
}) {
  return <Select value={value} items={items} onValueChange={(next) => { if (next) onChange(next); }}>
    <SelectTrigger id={id} aria-label={label} className='w-full min-w-0'><SelectValue placeholder={label} /></SelectTrigger>
    <SelectContent alignItemWithTrigger={false}>
      {Object.entries(items).map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
    </SelectContent>
  </Select>;
}

function ConditionRow({ kind, condition, fields, onChange, onRemove }: {
  readonly kind: InventoryKind;
  readonly condition: ConditionDraft;
  readonly fields: readonly InventoryField[];
  readonly onChange: (condition: ConditionDraft) => void;
  readonly onRemove: () => void;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const definition = fields.find(({ key }) => key === condition.field);
  const operators = definition ? inventoryConditionOperators(definition) : [];
  const valueLabel = t('inventory.filter.value');
  const { value } = condition;
  const updateValue = (next: ConditionDraft['value']) => onChange({ ...condition, value: next });
  return (
    <div className='grid min-w-0 gap-2 rounded-md bg-muted/40 p-2'>
      <div className='grid min-w-0 grid-cols-1 items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]'>
        <LabeledSelect label={t('inventory.filter.field')} value={definition?.key ?? ''}
          items={Object.fromEntries(fields.map(({ key }) => [key, t(`inventory.fields.${kind}.${key}`)]))} onChange={(field) => {
            const newField = fields.find(({ key }) => key === field);
            if (!newField) return;
            const op = inventoryConditionOperators(newField)[0];
            if (op) onChange({ ...condition, field, op, value: op === 'is' ? true : '' });
          }} />
        {definition ? <LabeledSelect label={t('inventory.filter.operator')} value={condition.op}
          items={Object.fromEntries(operators.map((op) => [op, t(`inventory.filter.operators.${op}`)]))} onChange={(next) => {
            const op = operators.find((operator) => operator === next);
            if (op) onChange({ ...condition, op });
          }} /> : <FieldError>{t('inventory.filter.unavailableField')}</FieldError>}
        <Button type='button' size='sm' variant='ghost' onClick={onRemove}>{t('inventory.filter.removeCondition')}</Button>
      </div>
      {definition ? <Field className='min-w-0'>
        <FieldLabel htmlFor={inputId}>{valueLabel}</FieldLabel>
        {definition.type === 'relation' ? <RelationPicker id={inputId} kind={kind} field={definition.key} multiple
          label={t(`inventory.fields.${kind}.${definition.key}`)} values={Array.isArray(value) ? value : []}
          includeDisabled={definition.target === 'providers'} onChange={updateValue} />
          : definition.type === 'date' ? <DatePicker id={inputId} value={dateFromWire(value)} clearable onChange={(date) => updateValue(date ? dateToWire(date) : '')} />
            : definition.type === 'boolean' ? <LabeledSelect id={inputId} label={valueLabel} value={String(value)}
              items={{ true: t('inventory.yes'), false: t('inventory.no') }} onChange={(next) => updateValue(next === 'true')} />
              : <Input id={inputId} type={definition.type === 'number' || definition.type === 'integer' ? 'number' : 'text'}
                step={definition.type === 'integer' ? 1 : 'any'} value={typeof value === 'string' ? value : ''}
                maxLength={inventoryQueryLimits.text} onChange={(event) => updateValue(event.target.value)} />}
      </Field> : null}
    </div>
  );
}
