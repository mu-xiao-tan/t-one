import { useTranslation } from '@nocobase/i18n/client';
import { useState, type ReactNode } from 'react';
import { RecordLink } from '#components/record-link';
import { providerLogoSource } from '../../../shared/provider-logo-url.js';
import { inventoryRoutes } from './catalog.js';
import { recordName, type InventoryRecord } from './model.js';

export function ProviderLogo({ record }: { readonly record: InventoryRecord }) {
  const source = providerLogoSource(record.logoUrl);
  return source ? <ProviderLogoImage key={source} src={source} /> : null;
}

export function ProviderLogoImage({ src, previewLabel, alt, fallback = null }: { readonly src: string; readonly previewLabel?: string; readonly alt?: string; readonly fallback?: ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  const size = previewLabel ? 48 : 20;
  return <img src={src} alt={previewLabel ?? alt ?? ''} width={size} height={size} loading={previewLabel ? undefined : 'lazy'} decoding='async' referrerPolicy='no-referrer'
    className={previewLabel ? 'size-12 shrink-0 rounded-sm object-contain' : 'size-5 shrink-0 rounded-sm object-contain'} onError={() => setFailed(true)} />;
}

export function ProviderCountLink({ record, kind }: {
  readonly record: InventoryRecord;
  readonly kind: 'servers' | 'domains';
}) {
  const { t, i18n } = useTranslation();
  const count = record.relatedCounts?.[kind];
  if (count === undefined) return t('inventory.emptyValue');
  return (
    <RecordLink to={{ pathname: `/${inventoryRoutes[kind]}`, search: `?${new URLSearchParams({ providerId: record.id })}` }}
      aria-label={t(`inventory.providerLinks.${kind}`, { count, name: recordName('providers', record, t('inventory.unnamed')) })}
      className='tabular-nums'>
      {count.toLocaleString(i18n.language)}
    </RecordLink>
  );
}
