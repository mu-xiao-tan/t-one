import { resolveAppBase } from '@nocobase/app-client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { PanelTop, X } from 'lucide-react';
import { useState } from 'react';

import { BrandWatermark } from '#components/brand-watermark';
import { brandTitleZh } from '#components/brand-title-zh';
import { brandTitleEn } from '#components/brand-wordmark-paths';
import { Button } from '#components/ui/button';

export function HomeIntro() {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const key = `t-one:home:intro-hidden:${resolveAppBase()}`;
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === 'true';
    } catch {
      return false;
    }
  });
  const title = t('home.title');
  const toggleLabel = t(hidden ? 'home.showIntro' : 'home.hideIntro');
  const isChinese = locale.startsWith('zh');

  function toggleIntro() {
    const next = !hidden;
    setHidden(next);
    try {
      if (next) localStorage.setItem(key, 'true');
      else localStorage.removeItem(key);
    } catch {
      // 浏览器禁用存储时，仍允许在当前页面关闭或恢复介绍。
    }
  }

  return (
    <header
      className={
        hidden
          ? 'flex justify-end'
          : 'group/intro @container relative isolate overflow-hidden rounded-xl border bg-card p-4 text-card-foreground sm:px-7 sm:py-6'
      }
    >
      {hidden ? (
        <h1 className='sr-only'>{title}</h1>
      ) : (
        <div className='flex items-center gap-6'>
          <div className='min-w-0 flex-1 pe-10 sm:pe-12 @2xl:pe-0'>
            <h1>
              <span className='sr-only'>{title}</span>
              <svg
                aria-hidden='true'
                focusable='false'
                className={
                  isChinese
                    ? 'block h-auto w-40 max-w-full sm:w-52'
                    : 'block h-auto w-52 max-w-full sm:w-80'
                }
                viewBox={
                  isChinese ? brandTitleZh.viewBox : brandTitleEn.viewBox
                }
                fill='currentColor'
              >
                {isChinese ? (
                  brandTitleZh.paths.map((path) => <path key={path} d={path} />)
                ) : (
                  <path d={brandTitleEn.path} />
                )}
              </svg>
            </h1>
            <p className='mt-3 max-w-xl text-sm leading-relaxed font-medium text-muted-foreground sm:text-base'>
              {t('home.tagline')}
            </p>
          </div>
          <BrandWatermark className='static hidden size-24 shrink-0 opacity-15 sm:w-24 @2xl:block' />
        </div>
      )}
      <Button
        type='button'
        variant='ghost'
        size={hidden ? 'default' : 'icon'}
        className={
          hidden
            ? 'min-h-11 text-muted-foreground'
            : 'absolute end-2 top-2 size-[44px] text-muted-foreground transition-opacity [@media(hover:hover)]:size-7 [@media(hover:hover)]:opacity-0 group-hover/intro:opacity-100 focus-visible:opacity-100'
        }
        aria-label={toggleLabel}
        aria-expanded={!hidden}
        title={hidden ? undefined : toggleLabel}
        onClick={toggleIntro}
      >
        {hidden ? (
          <>
            <PanelTop aria-hidden='true' data-icon='inline-start' />
            {toggleLabel}
          </>
        ) : (
          <X aria-hidden='true' className='size-3.5' />
        )}
      </Button>
    </header>
  );
}
