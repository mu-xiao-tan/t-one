import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { InventoryValue } from './values.js';
import { Button } from '#components/ui/button';
import { useListData } from '#hooks/use-list-data';
import { inventoryExpiry, inventoryExpiryWindowDays } from '../../../shared/inventory-expiry.js';
import { inventoryExpiryBuckets, type InventoryExpiryBucket } from '../../../shared/inventory-query.js';
import type { InventoryField } from '../../../shared/inventory.js';
import type { InventoryFilters } from './model.js';

const buckets = ['total', ...inventoryExpiryBuckets] as const;
type Counts = Readonly<Record<Exclude<(typeof buckets)[number], 'reminders'>, number> & { reminders?: number }>;

export function InventoryExpiryQuickFilters({ path, filters, active, canReadReminders, onChange }: {
  readonly path: string;
  readonly filters: InventoryFilters;
  readonly active: boolean;
  readonly canReadReminders: boolean;
  readonly onChange: (state: InventoryExpiryBucket | undefined) => void;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value && key !== 'expiry') query.set(key, value);
  const request = useListData<{ data: Counts }>(`${path}/expiryCounts?${query}`, { active, scopes: [path] });
  const counts = request.error ? undefined : request.data?.data;
  const number = new Intl.NumberFormat(locale);
  return (
    <section aria-label={t('inventory.expiry.summary')} className='flex min-w-0 max-w-full flex-wrap items-center gap-1'>
      <ul className='flex max-w-full flex-wrap gap-1 rounded-lg border bg-muted/40 p-0.5'>
        {buckets.filter((bucket) => bucket !== 'reminders' || canReadReminders).map((bucket) => {
          const state = bucket === 'total' ? undefined : bucket;
          const count = counts?.[bucket];
          const pressed = filters.expiry === state;
          const label = t(`inventory.expiry.${bucket}`);
          const displayCount = count === undefined ? t('inventory.emptyValue') : number.format(count);
          return (
            <li key={bucket}>
              <Button
                type='button'
                variant='ghost'
                aria-label={`${label} ${displayCount}`}
                aria-pressed={pressed}
                title={state === 'upcoming' ? t('inventory.expiry.window', { count: inventoryExpiryWindowDays }) : undefined}
                className='h-8 gap-1.5 px-2 text-muted-foreground aria-pressed:border-border aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-xs md:h-7'
                onClick={() => { if (!pressed) onChange(state); }}
              >
                <span>{label}</span>
                <span data-expiry-tint={count ? state : undefined} className='shrink-0 font-semibold tabular-nums'>
                  {displayCount}
                </span>
              </Button>
            </li>
          );
        })}
      </ul>
      {request.error ? <div role='alert' className='flex flex-wrap items-center gap-2 text-sm text-muted-foreground'>
        {t('inventory.expiry.failed')}<Button size='sm' variant='outline' onClick={request.reload}>{t('status.retry')}</Button>
      </div> : null}
    </section>
  );
}

export function InventoryExpiryValue({ field, value, today, numericOnly = false }: {
  readonly field: InventoryField;
  readonly value: unknown;
  readonly today: string;
  readonly numericOnly?: boolean;
}) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const expiry = inventoryExpiry(value, today);
  return (
    <span className='inline-flex flex-wrap items-center gap-x-2 gap-y-1'>
      <span className='tabular-nums'><InventoryValue field={field} value={value} /></span>
      {expiry ? <span data-inventory-expiry={expiry.state} className='inventory-expiry-badge inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium'>
        {numericOnly ? null : t(`inventory.expiry.${expiry.state}`)}
        <span className='sr-only'>{t('inventory.expiry.days', { count: expiry.days })}</span>
        <span className='font-semibold tabular-nums' aria-hidden='true'>
          {new Intl.NumberFormat(locale, { signDisplay: 'exceptZero' }).format(expiry.days)}
        </span>
      </span> : null}
    </span>
  );
}
