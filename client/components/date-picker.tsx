import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { cn } from 'cn';
import { format } from 'date-fns';
import { enUS } from 'react-day-picker/locale/en-US';
import { zhCN } from 'react-day-picker/locale/zh-CN';
import { CalendarIcon } from 'lucide-react';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { Button } from '#components/ui/button';
import { Calendar, CalendarDayButton } from '#components/ui/calendar';
import { Popover, PopoverContent, PopoverTrigger } from '#components/ui/popover';

interface DatePickerProps {
  readonly id?: string;
  readonly value: Date | undefined;
  readonly onChange: (date: Date | undefined) => void;
  readonly disabled?: boolean;
  readonly clearable?: boolean;
  readonly placeholder?: string;
  readonly className?: string;
}

function FocusedDayButton(props: ComponentProps<typeof CalendarDayButton>) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (props.modifiers.focused) ref.current?.focus();
  }, [props.modifiers.focused]);
  const buttonProps = { ...props, ref };
  return <CalendarDayButton {...buttonProps} />;
}

/** 只选择日历日期；调用方负责以本地年月日进行序列化。 */
export function DatePicker({
  id, value, onChange, disabled = false, clearable = false, placeholder, className,
}: DatePickerProps) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const dateLocale = locale.startsWith('zh') ? zhCN : enUS;
  const [open, setOpen] = useState(false);
  const [month, setMonth] = useState<Date>();
  const calendarRef = useRef<HTMLDivElement>(null);
  if (disabled && open) setOpen(false);
  const [today, setToday] = useState(() => new Date());
  const year = today.getFullYear();
  const selectedYear = value?.getFullYear() ?? year;

  function select(date: Date | undefined) {
    if (disabled) return;
    onChange(date);
    setOpen(false);
  }

  return (
    <Popover open={open && !disabled} onOpenChange={(next) => {
      if (next && !disabled) {
        const now = new Date();
        setToday(now);
        setMonth(value ?? now);
      }
      setOpen(next && !disabled);
    }}>
      <PopoverTrigger render={
        <Button id={id} type='button' variant='outline' disabled={disabled} data-empty={!value}
          className={cn('w-full justify-start px-2.5 text-left font-normal data-[empty=true]:text-muted-foreground', className)} />
      }>
        <CalendarIcon aria-hidden='true' data-icon='inline-start' />
        {value ? format(value, 'PPP', { locale: dateLocale }) : (placeholder ?? t('datePicker.placeholder'))}
      </PopoverTrigger>
      <PopoverContent align='start' className='w-auto p-0' initialFocus={() =>
        calendarRef.current?.querySelector<HTMLElement>('[role=grid] button[tabindex="0"]') ?? true
      }>
        <div ref={calendarRef}>
          <Calendar mode='single' autoFocus locale={dateLocale} components={{ DayButton: FocusedDayButton }}
            captionLayout='dropdown' reverseYears
            startMonth={new Date(Math.min(year - 100, selectedYear), 0, 1)}
            endMonth={new Date(Math.max(year + 100, selectedYear), 11, 1)}
            month={month ?? value ?? today} onMonthChange={setMonth}
            classNames={{
              dropdown_root: 'relative rounded-md border border-input px-1 focus-within:ring-2 focus-within:ring-ring',
              dropdown: 'absolute inset-0 h-full w-full cursor-pointer opacity-0',
            }}
            selected={value} onSelect={select} />
        </div>
        <div className='flex justify-between gap-2 border-t p-2'>
          <Button type='button' variant='ghost' size='sm' onClick={() => setMonth(today)}>
            {t('datePicker.backToToday')}
          </Button>
          {clearable && value ? (
            <Button type='button' variant='ghost' size='sm' onClick={() => select(undefined)}>
              {t('datePicker.clear')}
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}
