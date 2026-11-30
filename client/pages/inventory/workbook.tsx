import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { Download, EllipsisVertical, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '#components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/ui/dropdown-menu';
import type { InventoryKind } from '../../../shared/inventory.js';
import { inventoryRoutes } from './catalog.js';
import { SignInAgain } from './feedback.js';
import { inventoryPath, useInventoryAccess, workbookMime, type InventoryFilters } from './model.js';

export function useWorkbookDownload(kind: InventoryKind) {
  const api = useApiClient();
  const toaster = useToaster();
  const { t } = useTranslation();
  const active = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => active.current?.abort(), []);

  async function download(mode: 'template' | 'export', filters?: WorkbookFilters) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    try {
      const stream = await api.stream({ path: `${inventoryPath(kind)}/workbook/${mode}`, query: filters ? { ...filters } : undefined, headers: { Accept: workbookMime }, signal: controller.signal });
      const blob = await new Response(stream, { headers: { 'Content-Type': workbookMime } }).blob();
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `t-one-${kind}${mode === 'template' ? '-template' : ''}.xlsx`;
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
      toaster.show({ type: 'success', title: t('inventory.exportFile.downloaded') });
    } catch (error) {
      if (controller.signal.aborted) return;
      const reason = error instanceof ApiClientError ? error.reason : undefined;
      const title = reason === 'WORKBOOK_EXPORT_LIMIT' ? 'inventory.exportFile.limit' : 'inventory.exportFile.failed';
      throw new WorkbookDownloadError(title, error);
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, download };
}

export class WorkbookDownloadError extends Error {
  constructor(readonly translationKey: string, readonly original: unknown) {
    super(translationKey, { cause: original });
  }
}

interface WorkbookFilters extends InventoryFilters {
  readonly sort?: string;
  readonly order?: 'asc' | 'desc';
}

export function WorkbookTools({ kind, search, filters, sort, order }: { readonly kind: InventoryKind; readonly search: string; readonly filters: InventoryFilters; readonly sort?: string; readonly order?: 'asc' | 'desc' }) {
  const { t } = useTranslation();
  const importFile = useInventoryAccess(kind, 'import');
  const exportFile = useInventoryAccess(kind, 'export');
  const transfer = useWorkbookDownload(kind);
  const [error, setError] = useState<WorkbookDownloadError>();
  if (!importFile.can && !exportFile.can) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type='button' size='icon' variant='outline' aria-label={t('inventory.moreActions')} aria-busy={transfer.busy} />}>
          <EllipsisVertical aria-hidden='true' />
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>
          {importFile.can ? (
            <DropdownMenuItem render={<Link to={{ pathname: `/${inventoryRoutes[kind]}/import`, search }} />}>
              <Upload aria-hidden='true' />{t('inventory.actions.import.title')}
            </DropdownMenuItem>
          ) : null}
          {exportFile.can ? (
            <DropdownMenuItem disabled={transfer.busy} onClick={() => {
              setError(undefined);
              void transfer.download('export', { ...filters, sort, order }).catch((failure: unknown) => {
                if (failure instanceof WorkbookDownloadError) setError(failure);
              });
            }}>
              <Download aria-hidden='true' />{t('inventory.actions.export.title')}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {error ? <div role='alert' className='text-sm text-destructive'>
        {error.original instanceof ApiClientError && error.original.status === 401 ? <>{t('listFeedback.unauthenticated')} <SignInAgain /></> : t(error.translationKey)}
      </div> : null}
    </>
  );
}
