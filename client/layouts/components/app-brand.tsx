import { useTranslation } from '@nocobase/i18n/client';
import { resolveAssetUrl } from '@nocobase/app-client';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { BrandWordmark } from '#components/brand-wordmark';

export interface AppBrandProps {
  readonly compact?: boolean;
}

export function AppBrand(inputProps: AppBrandProps): ReactElement {
  const { t } = useTranslation();
  const { compact = false } = inputProps;

  return (
    <Link
      aria-label={t('navigation.brandHome', { defaultValue: 'T-One home' })}
      className='flex min-w-0 items-center text-foreground'
      to='/'
    >
      {compact ? (
        <img
          src={resolveAssetUrl('/assets/logo-mark.svg')}
          alt=''
          className='size-9 shrink-0'
        />
      ) : (
        <BrandWordmark className='h-9 w-auto max-w-full' decorative />
      )}
    </Link>
  );
}
