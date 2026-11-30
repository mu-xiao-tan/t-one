import { useTranslation } from '@nocobase/i18n/client';
import { Plus } from 'lucide-react';
import type { ReactElement } from 'react';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '#components/ui/field';
import { Input } from '#components/ui/input';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '#components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import {
  canSelectEmail,
  maxReminderDays,
  maxReminderRules,
  reminderChannels,
  reminderDirections,
  reminderKinds,
  type DraftRule,
  type DraftRules,
  type ReminderDirection,
  type ReminderKind,
  type ReminderPolicyView,
  type RuleErrors,
  type RuleErrorsByKind,
} from './model.js';

type RuleChange = Partial<Omit<DraftRule, 'id'>>;

type RulesEditorProps = {
  id: string;
  selected: ReminderKind;
  onSelect: (kind: ReminderKind) => void;
  rules: DraftRules;
  savedRules: ReminderPolicyView['rules'];
  emailAvailable: boolean;
  errors?: RuleErrorsByKind;
  canConfigure: boolean;
  disabled: boolean;
  onChange: (kind: ReminderKind, id: number, patch: RuleChange) => void;
  onRemove: (kind: ReminderKind, id: number) => void;
  onAdd: (kind: ReminderKind) => void;
};

export function RulesEditor({
  id,
  selected,
  onSelect,
  rules,
  savedRules,
  emailAvailable,
  errors,
  canConfigure,
  disabled,
  onChange,
  onRemove,
  onAdd,
}: RulesEditorProps): ReactElement {
  const { t } = useTranslation();
  const emailHelp = `${id}-email-help`;
  return (
    <section
      aria-labelledby={`${id}-rules-title`}
      className='@container/rules min-w-0 space-y-3 border-t pt-5'
    >
      <h3 id={`${id}-rules-title`} className='text-base font-semibold'>
        {t('inventoryReminders.rules.title')}
      </h3>
      <FieldDescription id={emailHelp} className='max-w-2xl'>
        {emailAvailable ? (
          t('inventoryReminders.emailHint')
        ) : (
          <>
            {t('inventoryReminders.errors.emailUnavailable')}{' '}
            {t('inventoryReminders.rules.emailUnavailableHint')}
            {' '}{t('inventoryReminders.emailSetup')}
          </>
        )}
      </FieldDescription>
      <Tabs
        value={selected}
        onValueChange={(value: unknown) => {
          if (value === 'servers' || value === 'domains') onSelect(value);
        }}
        className='min-w-0 gap-3'
      >
        <TabsList
          aria-labelledby={`${id}-rules-title`}
          className='h-auto max-w-full group-data-horizontal/tabs:h-auto'
        >
          {reminderKinds.map((kind) => (
            <TabsTrigger
              key={kind}
              value={kind}
              type='button'
              className='min-h-9 flex-none px-2.5 @2xl/rules:min-h-7'
            >
              {t(`inventoryReminders.rules.${kind}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        {reminderKinds.map((kind) => {
          const atLimit = rules[kind].length >= maxReminderRules;
          return (
            <TabsContent key={kind} value={kind} className='min-w-0 space-y-3'>
              {rules[kind].length === 0 ? (
                <FieldDescription>
                  {t('inventoryReminders.rules.empty')}
                </FieldDescription>
              ) : (
                <FieldGroup className='gap-3'>
                  {rules[kind].map((row, index) => (
                    <RuleRow
                      key={row.id}
                      id={`${id}-${kind}-${row.id}`}
                      number={index + 1}
                      row={row}
                      errors={errors?.[kind][row.id]}
                      emailHelp={emailHelp}
                      disableEmail={
                        !emailAvailable &&
                        !row.email &&
                        !canSelectEmail(row, savedRules[kind])
                      }
                      disabled={disabled}
                      onChange={(patch) => onChange(kind, row.id, patch)}
                      onRemove={
                        canConfigure ? () => onRemove(kind, row.id) : undefined
                      }
                    />
                  ))}
                </FieldGroup>
              )}
              {canConfigure ? (
                <div className='flex flex-wrap items-center gap-2'>
                  <Button
                    id={`${id}-${kind}-add`}
                    type='button'
                    variant='outline'
                    disabled={disabled || atLimit}
                    onClick={() => onAdd(kind)}
                    className='min-h-11 @2xl/rules:min-h-0'
                  >
                    <Plus aria-hidden='true' data-icon='inline-start' />
                    {t('inventoryReminders.rules.add')}
                  </Button>
                  {atLimit ? (
                    <FieldDescription>
                      {t('inventoryReminders.rules.limit')}
                    </FieldDescription>
                  ) : null}
                </div>
              ) : null}
            </TabsContent>
          );
        })}
      </Tabs>
    </section>
  );
}

function RuleRow({
  id,
  number,
  row,
  errors,
  emailHelp,
  disableEmail,
  disabled,
  onChange,
  onRemove,
}: {
  id: string;
  number: number;
  row: DraftRule;
  errors?: RuleErrors;
  emailHelp: string;
  disableEmail: boolean;
  disabled: boolean;
  onChange: (patch: RuleChange) => void;
  onRemove?: () => void;
}): ReactElement {
  const { t } = useTranslation();
  const timing = reminderDirections.map((value) => ({
    value,
    label: t(`inventoryReminders.rules.${value}`),
  }));
  const onExpiry = row.direction === 'on';
  const daysError = errors?.days ? `${id}-days-error` : undefined;
  const timeError = errors?.time ? `${id}-time-error` : undefined;
  return (
    <div
      id={id}
      role='group'
      aria-labelledby={`${id}-title`}
      aria-describedby={
        [daysError, timeError, errors?.channels && `${id}-channels-error`]
          .filter(Boolean)
          .join(' ') || undefined
      }
      tabIndex={-1}
      className='grid min-w-0 grid-cols-1 items-start gap-3 rounded-lg border p-3 focus-visible:ring-2 focus-visible:ring-ring @2xl/rules:grid-cols-[minmax(8.5rem,1.25fr)_minmax(4rem,.65fr)_minmax(8rem,1fr)_minmax(8.5rem,1.25fr)_auto]'
    >
      <p id={`${id}-title`} className='font-medium @2xl/rules:sr-only'>
        {t('inventoryReminders.rules.number', { number })}
      </p>
      <Field data-invalid={onExpiry && !!daysError} data-disabled={disabled}>
        <FieldLabel htmlFor={`${id}-direction`}>
          {t('inventoryReminders.rules.direction')}
        </FieldLabel>
        <Select<ReminderDirection>
          value={row.direction}
          items={timing}
          disabled={disabled}
          onValueChange={(direction) => {
            if (direction)
              onChange({
                direction,
                days: direction === 'on' ? '0' : onExpiry ? '1' : row.days,
              });
          }}
        >
          <SelectTrigger
            id={`${id}-direction`}
            className='min-h-11 w-full @2xl/rules:min-h-0'
            aria-invalid={onExpiry && !!daysError}
            aria-describedby={onExpiry ? daysError : undefined}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent alignItemWithTrigger={false}>
            <SelectGroup>
              {timing.map(({ value, label }) => (
                <SelectItem key={value} value={value}>
                  {label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        {onExpiry && errors?.days ? (
          <FieldError id={daysError}>
            {t(`inventoryReminders.errors.${errors.days}`)}
          </FieldError>
        ) : null}
      </Field>
      <Field
        data-invalid={!onExpiry && !!daysError}
        data-disabled={disabled || onExpiry}
      >
        <FieldLabel htmlFor={`${id}-days`}>
          {t('inventoryReminders.rules.days')}
        </FieldLabel>
        <Input
          id={`${id}-days`}
          type='number'
          inputMode='numeric'
          min={onExpiry ? 0 : 1}
          max={maxReminderDays}
          step={1}
          value={row.days}
          disabled={disabled || onExpiry}
          aria-invalid={!onExpiry && !!daysError}
          aria-describedby={onExpiry ? undefined : daysError}
          className='min-h-11 @2xl/rules:min-h-0'
          onChange={(event) => onChange({ days: event.target.value })}
        />
        {!onExpiry && errors?.days ? (
          <FieldError id={daysError}>
            {t(`inventoryReminders.errors.${errors.days}`)}
          </FieldError>
        ) : null}
      </Field>
      <Field data-invalid={!!timeError} data-disabled={disabled}>
        <FieldLabel htmlFor={`${id}-time`}>
          {t('inventoryReminders.time')}
        </FieldLabel>
        <Input
          id={`${id}-time`}
          type='time'
          value={row.time}
          disabled={disabled}
          aria-invalid={!!timeError}
          aria-describedby={timeError}
          className='min-h-11 max-w-full @2xl/rules:min-h-0'
          onChange={(event) => onChange({ time: event.target.value })}
        />
        {errors?.time ? (
          <FieldError id={timeError}>
            {t(`inventoryReminders.errors.${errors.time}`)}
          </FieldError>
        ) : null}
      </Field>
      <RuleChannels
        id={id}
        row={row}
        error={errors?.channels}
        emailHelp={emailHelp}
        disableEmail={disableEmail}
        disabled={disabled}
        onChange={onChange}
      />
      {onRemove ? (
        <div className='@2xl/rules:pt-6'>
          <Button
            type='button'
            variant='ghost'
            aria-label={t('inventoryReminders.rules.remove', { number })}
            disabled={disabled}
            onClick={onRemove}
            className='min-h-11 @2xl/rules:min-h-0'
          >
            {t('inventoryReminders.remove')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RuleChannels({
  id,
  row,
  error,
  emailHelp,
  disableEmail,
  disabled,
  onChange,
}: {
  id: string;
  row: DraftRule;
  error?: RuleErrors['channels'];
  emailHelp: string;
  disableEmail: boolean;
  disabled: boolean;
  onChange: (patch: RuleChange) => void;
}): ReactElement {
  const { t } = useTranslation();
  const errorId = error ? `${id}-channels-error` : undefined;
  return (
    <FieldSet className='min-w-0 gap-1' aria-describedby={errorId}>
      <FieldLegend variant='label' className='mb-0 font-medium'>
        {t('inventoryReminders.rules.channels')}
      </FieldLegend>
      <div className='flex flex-wrap gap-x-3'>
        {reminderChannels.map((channel) => {
          const checkboxId = `${id}-${channel}`;
          const unavailable = channel === 'email' && disableEmail;
          const description = (
            channel === 'email' ? [emailHelp, errorId] : [errorId]
          )
            .filter(Boolean)
            .join(' ');
          return (
            <Field
              key={channel}
              orientation='horizontal'
              className='w-auto'
              data-disabled={disabled || unavailable}
              data-invalid={!!error}
            >
              <Checkbox
                id={checkboxId}
                checked={row[channel]}
                disabled={disabled || unavailable}
                aria-invalid={!!error}
                aria-labelledby={`${checkboxId}-label`}
                aria-describedby={description || undefined}
                onCheckedChange={(checked) => onChange({ [channel]: checked })}
              />
              <FieldLabel
                id={`${checkboxId}-label`}
                htmlFor={checkboxId}
                className='min-h-11 items-center font-normal @2xl/rules:min-h-8'
              >
                {t(`inventoryReminders.rules.${channel}`)}
              </FieldLabel>
            </Field>
          );
        })}
      </div>
      {error ? (
        <FieldError id={errorId}>
          {t(`inventoryReminders.errors.${error}`)}
        </FieldError>
      ) : null}
    </FieldSet>
  );
}
