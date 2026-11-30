import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement, ReactNode } from 'react';

import { BrandWatermark } from '#components/brand-watermark';
import { BrandWordmark } from '#components/brand-wordmark';
import { AuthSplitLayout } from '#extensions/nocobase-auth-split-layout/auth-split-layout';

import './auth-page.css';

export interface AuthPageProps {
  readonly className?: string;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly footer?: ReactNode;
  readonly children: ReactNode;
}

/** 登录、注册和密码页面共用品牌与表单框架。 */
export function AuthPage({
  children,
  className,
  description,
  footer,
  title,
}: AuthPageProps): ReactElement {
  const { t } = useTranslation();
  return (
    <AuthSplitLayout
      aside={<BrandPanel />}
      asideLabel={t('auth.about')}
      className={['auth-page', className].filter(Boolean).join(' ')}
      description={description}
      footer={footer}
      name={<BrandWordmark className='block h-9 w-auto' />}
      title={title}
    >
      {children}
    </AuthSplitLayout>
  );
}

// 品牌区在两种颜色模式下均使用当前主题的专属深色面板。
function BrandPanel(): ReactElement {
  const { t } = useTranslation();

  return (
    <div className='auth-brand-panel relative isolate grid h-full place-items-center overflow-hidden p-12 text-white'>
      <BrandWatermark className='-end-16 -bottom-28 top-auto -z-10 w-[31rem] text-(--auth-brand-highlight) opacity-10 sm:-end-16 sm:w-[31rem]' />
      <div className='relative w-full max-w-md'>
        <BrandWordmark className='h-11 w-auto' decorative />
        <h2 className='mt-6 max-w-xs text-3xl leading-tight font-semibold tracking-tight text-balance'>
          {t('auth.brandTitle')}
        </h2>
        <p className='mt-4 max-w-sm text-sm leading-7 text-(--auth-brand-muted)'>
          {t('auth.brandDescription')}
        </p>
      </div>
    </div>
  );
}
