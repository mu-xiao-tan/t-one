import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import type { ReactElement } from 'react';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { ExportCard } from './export-card.js';
import { ImportCard } from './import-card.js';

export default function DataBackupPage(): ReactElement | null {
  const { t } = useTranslation();
  const { session } = useAuthentication();
  if (!session) return null;

  return (
    <PageContainer className='max-w-5xl'>
      <PageHeader
        title={t('dataBackup.title')}
        description={t('dataBackup.description')}
      />
      <div className='grid gap-4 lg:grid-cols-2' key={session.user.id}>
        <ExportCard />
        <ImportCard userId={session.user.id} />
      </div>
      <div className='flex flex-col gap-2 text-sm text-muted-foreground'>
        <p>{t('dataBackup.included')}</p>
        <p>{t('dataBackup.excluded')}</p>
        <p>
          {t('dataBackup.fullBackup')}{' '}
          <code className='wrap-anywhere text-foreground'>
            pnpm nocobase backup create --output ./t-one-backup.tar.gz
          </code>
        </p>
      </div>
    </PageContainer>
  );
}
