import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useLocale, useTranslation } from '@nocobase/i18n/client';
import { ArrowUpRight, Building2, Container, Globe, Network, Server } from 'lucide-react';
import type { ReactElement } from 'react';
import { Link } from 'react-router';

import { PageContainer } from '#components/page-container';
import { inventoryKinds, type InventoryKind } from '../../../shared/inventory.js';
import { inventoryResource, inventoryRoutes } from '../inventory/catalog.js';
import { useInventoryTotals } from '../inventory/totals-context.js';
import { HomeIntro } from './home-intro.js';
import { HomeMonitoring } from './monitoring.js';
import { Renewals } from './renewals.js';

const icons = { providers: Building2, servers: Server, domains: Globe, deployments: Network, dockers: Container };

function InventoryShortcut({ kind }: { readonly kind: InventoryKind }) {
  const { t } = useTranslation();
  const { locale } = useLocale();
  const total = useInventoryTotals()[kind];
  const id = inventoryResource(kind);
  const page = useCan({ resource: { type: 'page', id }, action: 'access' });
  const view = useCan({ resource: { type: 'composite', id }, action: 'view' });
  if (!page.can || !view.can) return null;
  const Icon = icons[kind];
  return (
    <Link to={`/${inventoryRoutes[kind]}`} className='group flex min-w-0 items-center gap-3 rounded-lg border bg-card p-3 text-card-foreground transition-colors hover:border-primary hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'>
      <Icon aria-hidden='true' className='size-4 shrink-0 text-primary' />
      <span className='min-w-0 flex-1 text-sm font-medium'>{t(`inventory.${kind}.title`)}</span>
      {total !== undefined ? <span className='shrink-0 rounded-md bg-muted px-1.5 py-0.5 text-xs font-semibold text-foreground tabular-nums'>{total.toLocaleString(locale)}</span> : null}
      <ArrowUpRight aria-hidden='true' className='size-3.5 shrink-0 text-muted-foreground group-hover:text-primary' />
    </Link>
  );
}

export default function HomePage(): ReactElement {
  const { t } = useTranslation();
  return (
    <PageContainer>
      <HomeIntro />
      <nav aria-label={t('inventory.title')} className='grid grid-cols-2 gap-2 empty:hidden sm:grid-cols-3 xl:grid-cols-5'>
        {inventoryKinds.map((kind) => <InventoryShortcut key={kind} kind={kind} />)}
      </nav>
      <HomeMonitoring />
      <Renewals />
    </PageContainer>
  );
}
