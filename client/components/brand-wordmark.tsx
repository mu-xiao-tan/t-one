import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { BRAND_MARK_BODY, BRAND_MARK_DETAILS } from './brand-mark-geometry.js';
import { brandTitleZh } from './brand-title-zh.js';
import { brandWordmarkEn } from './brand-wordmark-paths.js';

/** 图形与本地化字标共用一个坐标系，随容器前景色适配浅色和深色。 */
export function BrandWordmark({
  className,
  decorative = false,
}: {
  readonly className?: string;
  readonly decorative?: boolean;
}): ReactElement {
  const { t, i18n } = useTranslation();
  const language = i18n?.resolvedLanguage ?? i18n?.language;
  const isChinese = language?.startsWith('zh');
  const width = isChinese ? 136 : 128;

  return (
    <svg
      aria-hidden={decorative || undefined}
      aria-label={
        decorative ? undefined : t('app.title', { defaultValue: 'T-One' })
      }
      className={className}
      focusable='false'
      role={decorative ? undefined : 'img'}
      viewBox={`0 0 ${width} 32`}
      width={width}
      height='32'
    >
      <path
        d={BRAND_MARK_BODY}
        fill='#243b50'
        stroke='#b6c8d3'
        strokeWidth='0.8'
        strokeLinejoin='round'
      />
      <path d={BRAND_MARK_DETAILS} fill='#b6c8d3' />
      <svg
        x='40'
        y='5'
        width={isChinese ? 92 : 84}
        height='22'
        viewBox={isChinese ? brandTitleZh.viewBox : brandWordmarkEn.viewBox}
        fill='currentColor'
      >
        {isChinese ? (
          brandTitleZh.paths.map((path) => <path key={path} d={path} />)
        ) : (
          <path d={brandWordmarkEn.path} />
        )}
      </svg>
    </svg>
  );
}
