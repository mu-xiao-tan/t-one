import type { Column, SortDirection } from '@tanstack/react-table';
import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from 'lucide-react';
import type { ComponentPropsWithoutRef, ReactElement, ReactNode } from 'react';

import { Button } from '#components/ui/button';
import { cn } from 'cn';

export interface DataTableColumnHeaderProps<TData, TValue> extends Omit<
  ComponentPropsWithoutRef<'div'>,
  'title'
> {
  readonly column: Column<TData, TValue>;
  readonly title: ReactNode;
}

function SortIcon({
  direction,
}: {
  readonly direction: SortDirection | false;
}): ReactElement {
  if (direction === 'desc') return <ArrowDownIcon />;
  if (direction === 'asc') return <ArrowUpIcon />;
  return <ChevronsUpDownIcon />;
}

/**
 * A column header that cycles through ascending, descending and no sort.
 * Use it as the `header` of a column definition:
 * `header: ({ column }) => <DataTableColumnHeader column={column} title='Email' />`.
 */
export function DataTableColumnHeader<TData, TValue>({
  column,
  title,
  className,
  ...props
}: DataTableColumnHeaderProps<TData, TValue>): ReactElement {
  const direction = column.getIsSorted();

  if (!column.getCanSort()) {
    return (
      <div className={cn(className)} {...props}>
        {title}
      </div>
    );
  }

  return (
    <div className={cn('flex items-center gap-2', className)} {...props}>
      <Button
        type='button'
        variant='ghost'
        size='sm'
        className='-ml-3 h-8'
        onClick={() => column.toggleSorting()}
      >
        <span>{title}</span>
        <SortIcon direction={direction} />
      </Button>
    </div>
  );
}
