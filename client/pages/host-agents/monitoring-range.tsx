import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { DatePicker } from '#components/date-picker';
import { Button } from '#components/ui/button';
import { FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { dayMs, monitoringPresets, validMonitoringSpan, type MonitoringRange } from '../../../shared/monitoring-window.js';

export function MonitoringRangePicker({ value, onChange, onEditingChange }: {
  readonly value: MonitoringRange;
  readonly onChange: (range: MonitoringRange) => void;
  readonly onEditingChange?: (editing: boolean) => void;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const id = useId();
  const [editing, setEditing] = useState(false);
  function edit(next: boolean) {
    setEditing(next);
    onEditingChange?.(next);
  }
  const custom = typeof value !== 'number';
  const items = monitoringPresets.map((preset) => ({ value: String(preset), label: preset === 1 ? t('agentTelemetry.last24Hours')
    : preset < 1 ? t('hostAgents.monitoring.hours', { count: preset * 24 }) : t('hostAgents.monitoring.days', { count: preset }) }));
  items.push({ value: 'custom', label: t('hostAgents.monitoring.custom') });
  return <div className='min-w-0 space-y-2'>
    <div className='flex min-w-0 flex-wrap items-center gap-2'>
      <FieldLabel htmlFor={id}>{t('hostAgents.monitoring.range')}</FieldLabel>
      <Select items={items} value={editing || custom ? 'custom' : String(value)} onValueChange={(next) => {
        if (next === 'custom') edit(true);
        else if (next !== null) { onChange(Number(next)); edit(false); }
      }}>
        <SelectTrigger id={id} className='max-w-full'><SelectValue /></SelectTrigger>
        <SelectContent>{items.map((item) => <SelectItem key={item.value} value={item.value}>{item.label}</SelectItem>)}</SelectContent>
      </Select>
      {custom && !editing ? <Button type='button' variant='outline' size='sm' onClick={() => edit(true)}>{t('hostAgents.monitoring.editRange')}</Button> : null}
    </div>
    {editing ? <CustomRange initial={value} cancel={() => edit(false)} apply={(range) => { onChange(range); edit(false); }} /> : custom ? (
      <p className='text-sm text-muted-foreground'>{new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).formatRange(value[0], value[1])}</p>
    ) : null}
  </div>;
}

type LocalDateTime = { date: Date | undefined; time: string };

function localParts(at: number): LocalDateTime {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, '0');
  return { date, time: `${pad(date.getHours())}:${pad(date.getMinutes())}` };
}

function localTimestamp({ date, time }: LocalDateTime) {
  if (!date || !time) return NaN;
  const [hour, minute] = time.split(':').map(Number);
  const next = new Date(date);
  next.setHours(hour, minute, 0, 0);
  // 跳过的夏令时时刻不应悄悄变成另一时刻。
  return next.getHours() === hour && next.getMinutes() === minute ? next.getTime() : NaN;
}

function CustomRange({ initial, cancel, apply }: {
  readonly initial: MonitoringRange;
  readonly cancel: () => void;
  readonly apply: (value: MonitoringRange) => void;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const [draft, setDraft] = useState(() => {
    const now = Date.now();
    const [start, end] = typeof initial === 'number' ? [now - initial * dayMs, now] : initial;
    return { start: localParts(start), end: localParts(end) };
  });
  const from = localTimestamp(draft.start);
  const to = localTimestamp(draft.end);
  const valid = validMonitoringSpan(from, to);
  const timezone = new Intl.DateTimeFormat(locale).resolvedOptions().timeZone;
  return <div className='space-y-2 rounded-md border p-2.5'>
    <p className='text-sm text-muted-foreground'>{t('hostAgents.monitoring.customHint', { timezone })}</p>
    <RangeEndpoint name='start' value={draft.start} onChange={(start) => setDraft({ ...draft, start })} />
    <RangeEndpoint name='end' value={draft.end} onChange={(end) => setDraft({ ...draft, end })} />
    {!valid ? <p role='status' className='text-sm text-destructive'>{t('hostAgents.monitoring.invalidRange')}</p> : null}
    <div className='flex flex-wrap justify-end gap-2'>
      <Button type='button' variant='outline' size='sm' onClick={cancel}>{t('actions.cancel')}</Button>
      <Button type='button' size='sm' disabled={!valid} onClick={() => apply([from, to])}>{t('hostAgents.monitoring.applyRange')}</Button>
    </div>
  </div>;
}

function RangeEndpoint({ name, value, onChange }: {
  readonly name: 'start' | 'end';
  readonly value: LocalDateTime;
  readonly onChange: (next: LocalDateTime) => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  return <div className='flex flex-wrap gap-2'>
    <div className='min-w-0 flex-1 basis-36 space-y-1'>
      <FieldLabel htmlFor={`${id}-date`}>{t(`hostAgents.monitoring.${name}Date`)}</FieldLabel>
      <DatePicker id={`${id}-date`} value={value.date} onChange={(date) => onChange({ ...value, date })} />
    </div>
    <div className='min-w-0 space-y-1'>
      <FieldLabel htmlFor={`${id}-time`}>{t(`hostAgents.monitoring.${name}Time`)}</FieldLabel>
      <Input id={`${id}-time`} type='time' className='w-auto max-w-full' value={value.time} onChange={(event) => onChange({ ...value, time: event.currentTarget.value })} />
    </div>
  </div>;
}
