import { ApiClientError, useApiClient } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { Download } from 'lucide-react';
import { useEffect, useRef, useState, type ReactElement } from 'react';

import { PendingButton } from '#components/pending-button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '#components/ui/card';
import { FieldError } from '#components/ui/field';
import { SettingsError } from '../shared.js';

export function ExportCard(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const activeRef = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [started, setStarted] = useState(false);
  const [error, setError] = useState<unknown>();
  useEffect(() => () => activeRef.current?.abort(), []);

  async function download(): Promise<void> {
    if (activeRef.current) return;
    const controller = new AbortController();
    activeRef.current = controller;
    setBusy(true);
    setStarted(false);
    setError(undefined);
    try {
      const stream = await api.stream({
        path: 'dataBackup/export',
        headers: { Accept: 'application/json' },
        signal: controller.signal,
      });
      const blob = await new Response(stream, {
        headers: { 'Content-Type': 'application/json' },
      }).blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 't-one-basic-data.json';
      document.body.append(link);
      try {
        link.click();
      } finally {
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
      setStarted(true);
    } catch (failure) {
      if (!controller.signal.aborted) setError(failure);
    } finally {
      activeRef.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  const status = error instanceof ApiClientError ? error.status : undefined;
  const accessError = status === 401 || status === 403;
  const limitError =
    error instanceof ApiClientError && error.reason === 'DATA_BACKUP_LIMIT';

  return (
    <Card className='min-w-0'>
      <CardHeader>
        <CardTitle role='heading' aria-level={2}>
          {t('dataBackup.export.title')}
        </CardTitle>
        <CardDescription>{t('dataBackup.export.description')}</CardDescription>
      </CardHeader>
      <CardContent className='flex flex-col gap-3'>
        <div>
          <PendingButton
            type='button'
            className='h-11 md:h-8'
            busy={busy}
            disabled={accessError}
            pendingLabel={t('dataBackup.export.pending')}
            onClick={() => void download()}
          >
            <Download data-icon='inline-start' aria-hidden='true' />
            {t('dataBackup.export.action')}
          </PendingButton>
        </div>
        {accessError ? (
          <SettingsError error={error} />
        ) : error ? (
          <FieldError>
            {limitError
              ? t('dataBackup.export.limit')
              : t('dataBackup.export.failed')}
          </FieldError>
        ) : null}
        <p role='status' className='empty:sr-only'>
          {started ? t('dataBackup.export.started') : null}
        </p>
      </CardContent>
    </Card>
  );
}
