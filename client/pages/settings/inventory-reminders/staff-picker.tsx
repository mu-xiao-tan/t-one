import { useTranslation } from '@nocobase/i18n/client';
import { useId, useState, type ReactElement } from 'react';
import { Button } from '#components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '#components/ui/dialog';
import { Field, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { useListData } from '#hooks/use-list-data';
import { SettingsError, SettingsLoading } from '../shared.js';
import { remindersApi, type Paged, type StaffMember, type WithData } from './model.js';

export function StaffPicker({ selected, editable, onChange }: {
  selected: string[];
  editable: boolean;
  onChange: (value: string[]) => void;
}): ReactElement {
  const { t } = useTranslation();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [added, setAdded] = useState<StaffMember[]>([]);
  const initial = useListData<WithData<StaffMember[]>>(`${remindersApi}/selectedStaff`, { active: selected.length > 0 });
  const names = new Map([...(initial.data?.data ?? []), ...added].map(({ id, label }) => [id, label]));

  return (
    <section className='min-w-0 space-y-3 border-t pt-5' aria-labelledby={`${id}-title`}>
      <div className='flex flex-wrap items-start justify-between gap-3'>
        <div className='min-w-0 space-y-1'>
          <h3 id={`${id}-title`} className='text-base font-semibold'>{t('inventoryReminders.staff')}</h3>
          <p className='text-sm text-muted-foreground'>{t('inventoryReminders.staffHint')}</p>
        </div>
        {editable ? (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger render={<Button type='button' variant='outline' disabled={selected.length >= 100} />}>
              {t('inventoryReminders.chooseStaff')}
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>{t('inventoryReminders.chooseStaff')}</DialogTitle>
                <DialogDescription>{t('inventoryReminders.chooseStaffHint')}</DialogDescription>
              </DialogHeader>
              {open ? <StaffOptions selected={selected} onAdd={(item) => {
                setAdded((previous) => previous.some(({ id }) => id === item.id) ? previous : [...previous, item]);
                onChange([...selected, item.id]);
              }} /> : null}
              <DialogFooter>
                <DialogClose render={<Button type='button' />}>{t('inventoryReminders.doneStaff')}</DialogClose>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        ) : null}
      </div>
      <SettingsError error={initial.error} retry={initial.reload} />
      {initial.loading && selected.some((key) => !names.has(key)) ? <SettingsLoading /> : null}
      {selected.length ? (
        <ul aria-label={t('inventoryReminders.selectedStaff')} className='divide-y rounded-lg border px-3'>
          {selected.map((key) => {
            const label = names.get(key);
            if (!label && (initial.loading || initial.error)) return null;
            const name = label ?? t('inventoryReminders.unavailableStaff');
            return <li key={key} className='flex items-center justify-between gap-3 py-2 text-sm'><span className='min-w-0 wrap-anywhere'>{name}</span>
              {editable ? <Button type='button' variant='ghost' size='sm' aria-label={t('inventoryReminders.removeStaff', { name })} onClick={() => onChange(selected.filter((id) => id !== key))}>{t('inventoryReminders.remove')}</Button> : null}
            </li>;
          })}
        </ul>
      ) : <p className='text-sm text-muted-foreground'>{t('inventoryReminders.noStaff')}</p>}
    </section>
  );
}

function StaffOptions({ selected, onAdd }: { selected: readonly string[]; onAdd: (item: StaffMember) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ q: query, page: String(page) });
  const results = useListData<Paged<StaffMember>>(`${remindersApi}/staff?${params}`);
  const available = results.data?.data.filter((item) => !selected.includes(item.id)) ?? [];

  function find() {
    setQuery(search.trim());
    setPage(1);
  }

  return (
    <div className='min-w-0 space-y-3'>
      <Field>
        <FieldLabel htmlFor={id}>{t('inventoryReminders.searchStaff')}</FieldLabel>
        <div className='flex items-center gap-2'>
          <Input id={id} value={search} maxLength={100} onChange={(event) => setSearch(event.target.value)} onKeyDown={(event) => {
            if (event.key === 'Enter') { event.preventDefault(); find(); }
          }} />
          <Button type='button' variant='outline' onClick={find}>{t('inventoryReminders.search')}</Button>
        </div>
      </Field>
      <SettingsError error={results.error} retry={results.reload} />
      {results.loading ? <p role='status' className='text-sm text-muted-foreground'>{t('inventoryReminders.loadingStaff')}</p> : null}
      {!results.loading && !results.error && results.data ? (
        <>
          {available.length ? (
            <ul className='divide-y'>
              {available.map((item) => <li key={item.id} className='flex items-center justify-between gap-3 py-2'>
                <span className='min-w-0 wrap-anywhere'>{item.label}</span>
                <Button type='button' variant='outline' size='sm' disabled={selected.length >= 100} aria-label={t('inventoryReminders.addStaff', { name: item.label })} onClick={() => onAdd(item)}>{t('inventoryReminders.add')}</Button>
              </li>)}
            </ul>
          ) : <p className='text-sm text-muted-foreground'>{t('inventoryReminders.staffEmpty')}</p>}
          {page > 1 || results.data.meta.hasMore ? (
            <div className='flex gap-2'>
              <Button type='button' variant='outline' size='sm' disabled={page === 1} onClick={() => setPage(page - 1)}>{t('inventoryReminders.previous')}</Button>
              <Button type='button' variant='outline' size='sm' disabled={!results.data.meta.hasMore} onClick={() => setPage(page + 1)}>{t('inventoryReminders.next')}</Button>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
