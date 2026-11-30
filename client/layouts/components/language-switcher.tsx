import { useAppLocale } from '@nocobase/app-plugin-i18n/client';
import { useTranslation } from '@nocobase/i18n/client';
import { Languages } from 'lucide-react';
import type { ReactElement } from 'react';

import { Button } from '#components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '#components/ui/dropdown-menu';
import { cn } from 'cn';

import { useLocaleChange } from './use-locale-change.js';

export interface LanguageSwitcherProps {
  readonly className?: string;
  readonly standalone?: boolean;
}

/** 账户菜单和登录页共用语言选择，持久化由插件按身份处理。 */
export function LanguageSwitcher({
  className,
  standalone = false,
}: LanguageSwitcherProps): ReactElement | null {
  const { locale, locales, switching } = useAppLocale();
  const { t } = useTranslation();
  const handleLocaleChange = useLocaleChange();

  // With one language there is nothing to choose.
  if (locales.length < 2) return null;

  const label = t('actions.language', { defaultValue: 'Language' });
  const current =
    locales.find((definition) => definition.locale === locale)?.label ?? locale;
  const choices = (
    <DropdownMenuRadioGroup value={locale} onValueChange={handleLocaleChange}>
      {locales.map((definition) => (
        <DropdownMenuRadioItem
          closeOnClick
          key={definition.locale}
          value={definition.locale}
          disabled={switching}
        >
          {definition.label}
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>
  );

  if (standalone) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type='button'
              variant='outline'
              className={cn('min-h-11 md:min-h-8', className)}
            />
          }
          disabled={switching}
        >
          <Languages aria-hidden='true' />
          {label} · {current}
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>{choices}</DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger
        className={cn('gap-2', className)}
        disabled={switching}
      >
        <Languages aria-hidden='true' className='size-4' />
        <span className='flex-1'>{label}</span>
        <span className='text-muted-foreground'>{current}</span>
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>{choices}</DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}
