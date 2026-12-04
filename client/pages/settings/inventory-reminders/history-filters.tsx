import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState } from 'react';
import { Button } from '#components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '#components/ui/dialog';
import { Field, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '#components/ui/select';
import { useListData } from '#hooks/use-list-data';
import { SettingsError, SettingsLoading } from '../shared.js';
import { ReminderPagination } from './pagination.js';
import { historyStatuses, reminderKinds, remindersApi, type HistoryFilters, type Paged, type ReminderKind } from './model.js';

type Resource = NonNullable<HistoryFilters['resource']>;

export function ReminderHistoryFilters({ filters, change, identity }: { filters: HistoryFilters; change: (value: HistoryFilters) => void; identity: unknown }) {
  const { t } = useTranslation();
  const id = useId();
  const kinds = [{ value: 'all', label: t('inventoryReminders.history.allTypes') }, ...reminderKinds.map((kind) => ({ value: kind, label: t(`inventoryReminders.rules.${kind}`) }))];
  const states = [{ value: 'all', label: t('inventoryReminders.history.allStatuses') }, ...historyStatuses.map((status) => ({ value: status, label: t(`inventoryReminders.status.${status}`) }))];
  return <div className='mb-4 grid min-w-0 gap-3 sm:grid-cols-3'>
    <Field>
      <FieldLabel id={`${id}-kind`}>{t('inventoryReminders.history.resourceType')}</FieldLabel>
      <Select items={kinds} value={filters.kind ?? 'all'} onValueChange={(value) => {
        if (value !== filters.kind) change({ ...filters, kind: value === 'servers' || value === 'domains' ? value : undefined, resource: undefined });
      }}>
        <SelectTrigger aria-labelledby={`${id}-kind`} className='w-full'><SelectValue /></SelectTrigger>
        <SelectContent>{kinds.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
    <Field>
      <FieldLabel id={`${id}-resource`}>{t('inventoryReminders.history.resource')}</FieldLabel>
      {filters.kind ? <ResourcePicker key={filters.kind} kind={filters.kind} identity={identity} selected={filters.resource}
        change={(resource) => change({ ...filters, resource })} labelId={`${id}-resource`} />
        : <Button variant='outline' type='button' aria-labelledby={`${id}-resource`} disabled>{t('inventoryReminders.history.chooseResource')}</Button>}
    </Field>
    <Field>
      <FieldLabel id={`${id}-status`}>{t('inventoryReminders.history.status')}</FieldLabel>
      <Select items={states} value={filters.status ?? 'all'} onValueChange={(value) => change({ ...filters, status: historyStatuses.find((status) => status === value) })}>
        <SelectTrigger aria-labelledby={`${id}-status`} className='w-full'><SelectValue /></SelectTrigger>
        <SelectContent>{states.map(({ value, label }) => <SelectItem key={value} value={value}>{label}</SelectItem>)}</SelectContent>
      </Select>
    </Field>
  </div>;
}

function ResourcePicker({ kind, identity, selected, change, labelId }: {
  kind: ReminderKind; identity: unknown; selected?: Resource; change: (value?: Resource) => void; labelId: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return <div className='flex min-w-0 gap-2'>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<Button type='button' aria-labelledby={labelId} variant='outline' className='min-w-0 flex-1' />}>
        <span className='truncate'>{selected?.label ?? t('inventoryReminders.history.chooseResource')}</span>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('inventoryReminders.history.chooseResource')}</DialogTitle>
          <DialogDescription>{t('inventoryReminders.history.resourceHint')}</DialogDescription>
        </DialogHeader>
        {open ? <ResourceOptions kind={kind} identity={identity} select={(value) => { change(value); setOpen(false); }} /> : null}
      </DialogContent>
    </Dialog>
    {selected ? <Button type='button' variant='ghost' aria-label={t('inventoryReminders.history.clearResource')} onClick={() => change()}>{t('inventoryReminders.remove')}</Button> : null}
  </div>;
}

function ResourceOptions({ kind, identity, select }: { kind: ReminderKind; identity: unknown; select: (value: Resource) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ kind, q: query, page: String(page) });
  const results = useListData<Paged<Resource>>(`${remindersApi}/historyResources?${params}`, { identity });
  return <div className='min-w-0 space-y-3'>
    <form onSubmit={(event) => { event.preventDefault(); setQuery(search.trim()); setPage(1); }}>
      <Field>
        <FieldLabel htmlFor={id}>{t('inventoryReminders.history.resourceSearch')}</FieldLabel>
        <div className='flex gap-2'>
          <Input id={id} type='search' maxLength={100} value={search} onChange={(event) => setSearch(event.target.value)} />
          <Button type='submit' variant='outline'>{t('inventoryReminders.search')}</Button>
        </div>
      </Field>
    </form>
    <SettingsError error={results.error} retry={results.reload} />
    {results.loading ? <SettingsLoading /> : null}
    {!results.loading && !results.error && results.data ? <>
      {results.data.data.length ? <ul className='max-h-64 divide-y overflow-y-auto'>
        {results.data.data.map((item) => <li key={item.id}>
          <Button type='button' variant='ghost' className='h-auto min-h-9 w-full justify-start whitespace-normal' aria-label={t('inventoryReminders.history.selectResource', { name: item.label })} onClick={() => select(item)}>
            <span className='min-w-0 wrap-anywhere text-left'>{item.label}</span>
          </Button>
        </li>)}
      </ul> : <p className='text-sm text-muted-foreground'>{t('inventoryReminders.history.resourceEmpty')}</p>}
      <ReminderPagination page={page} hasMore={results.data.meta.hasMore} change={setPage} />
    </> : null}
  </div>;
}
