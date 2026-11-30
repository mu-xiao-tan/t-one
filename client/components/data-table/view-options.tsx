import { useTranslation } from '@nocobase/i18n/client';
import type { Column, Table as TableInstance } from '@tanstack/react-table';
import { ArrowDownIcon, ArrowUpIcon, Settings2Icon } from 'lucide-react';
import type { ReactElement, ReactNode } from 'react';

import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from '#components/ui/popover';

export interface DataTableViewOptionsProps<TData> {
  readonly table: TableInstance<TData>;
  readonly className?: string;
  /** Label for a column in the menu; defaults to the column id. */
  readonly getColumnLabel?: (column: Column<TData, unknown>) => ReactNode;
}

/**
 * A "View" panel for showing, hiding and reordering non-structural columns.
 * Non-hideable columns stay outside the panel so structural cells remain in place.
 */
export function DataTableViewOptions<TData>({
  table,
  className,
  getColumnLabel,
}: DataTableViewOptionsProps<TData>): ReactElement | null {
  const { t } = useTranslation();
  const columns = table.getAllLeafColumns().filter((column) => column.getCanHide());
  if (columns.length === 0) return null;

  function move(index: number, delta: number) {
    const from = columns[index];
    const to = columns[index + delta];
    if (!from || !to) return;
    const order = table.getAllLeafColumns().map(({ id }) => id);
    const fromIndex = order.indexOf(from.id);
    const toIndex = order.indexOf(to.id);
    [order[fromIndex], order[toIndex]] = [to.id, from.id];
    table.setColumnOrder(order);
  }

  const controls = columns.map((column, index) => {
    const label = getColumnLabel?.(column) ?? column.id;
    const name = typeof label === 'string' ? label : column.id;
    return (
      <li
        key={column.id}
        className='flex items-center gap-2 rounded-md px-2 hover:bg-muted'
      >
        <label className='flex min-h-8 min-w-0 flex-1 items-center gap-2 wrap-anywhere'>
          <Checkbox
            checked={column.getIsVisible()}
            onCheckedChange={(checked) => column.toggleVisibility(checked)}
          />
          {label}
        </label>
        <div className='flex shrink-0 items-center gap-1'>
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            aria-label={t('dataTable.moveColumnUp', { column: name })}
            disabled={index === 0}
            focusableWhenDisabled
            onClick={() => move(index, -1)}
          >
            <ArrowUpIcon aria-hidden='true' />
          </Button>
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            aria-label={t('dataTable.moveColumnDown', { column: name })}
            disabled={index === columns.length - 1}
            focusableWhenDisabled
            onClick={() => move(index, 1)}
          >
            <ArrowDownIcon aria-hidden='true' />
          </Button>
        </div>
      </li>
    );
  });

  const viewLabel = t('dataTable.view', { defaultValue: 'View' });
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            type='button'
            variant='outline'
            size='icon'
            className={className}
            aria-label={viewLabel}
            title={viewLabel}
          />
        }
      >
        <Settings2Icon aria-hidden='true' />
      </PopoverTrigger>
      <PopoverContent align='end' className='w-80 max-w-[calc(100vw-2rem)]'>
        <PopoverTitle>
          {t('dataTable.toggleColumns', { defaultValue: 'Toggle columns' })}
        </PopoverTitle>
        <ul className='max-h-[min(24rem,50dvh)] overflow-y-auto'>
          {controls}
        </ul>
        <Button
          type='button'
          variant='outline'
          size='sm'
          className='self-start'
          onClick={() => {
            table.resetColumnOrder(true);
            table.resetColumnVisibility(true);
          }}
        >
          {t('dataTable.resetColumns')}
        </Button>
      </PopoverContent>
    </Popover>
  );
}
