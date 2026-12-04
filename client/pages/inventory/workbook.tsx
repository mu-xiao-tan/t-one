import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { Download, EllipsisVertical, Upload } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Button } from '#components/ui/button';
import { Checkbox } from '#components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '#components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '#components/ui/dropdown-menu';
import { useListData } from '#hooks/use-list-data';
import type { InventoryKind } from '../../../shared/inventory.js';
import { inventoryRoutes } from './catalog.js';
import { ReadFeedback, SignInAgain } from './feedback.js';
import { inventoryPath, useInventoryAccess, workbookMime, type InventoryFilters } from './model.js';

// eslint-disable-next-line react-refresh/only-export-components -- 导入模板和导出共用同一下载入口。
export function useWorkbookDownload(kind: InventoryKind) {
  const api = useApiClient();
  const toaster = useToaster();
  const { t } = useTranslation();
  const activeRef = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => activeRef.current?.abort(), []);

  async function download(mode: 'template' | 'export', filters?: WorkbookFilters) {
    if (activeRef.current) return;
    const controller = new AbortController();
    activeRef.current = controller;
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
      activeRef.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return { busy, download };
}

// eslint-disable-next-line react-refresh/only-export-components -- 两个工作簿入口统一处理下载失败。
export class WorkbookDownloadError extends Error {
  constructor(readonly translationKey: string, readonly original: unknown) {
    super(translationKey, { cause: original });
  }
}

interface WorkbookFilters extends InventoryFilters {
  readonly sort?: string;
  readonly order?: 'asc' | 'desc';
  readonly columns?: string;
}

export function WorkbookTools({ kind, search, filters, sort, order }: { readonly kind: InventoryKind; readonly search: string; readonly filters: InventoryFilters; readonly sort?: string; readonly order?: 'asc' | 'desc' }) {
  const { t } = useTranslation();
  const importFile = useInventoryAccess(kind, 'import');
  const exportFile = useInventoryAccess(kind, 'export');
  const [exportOpen, setExportOpen] = useState(false);
  if (!importFile.can && !exportFile.can) return null;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button type='button' size='icon' variant='outline' aria-label={t('inventory.moreActions')} />}>
          <EllipsisVertical aria-hidden='true' />
        </DropdownMenuTrigger>
        <DropdownMenuContent align='end'>
          {importFile.can ? (
            <DropdownMenuItem render={<Link to={{ pathname: `/${inventoryRoutes[kind]}/import`, search }} />}>
              <Upload aria-hidden='true' />{t('inventory.actions.import.title')}
            </DropdownMenuItem>
          ) : null}
          {exportFile.can ? (
            <DropdownMenuItem onClick={() => setExportOpen(true)}>
              <Download aria-hidden='true' />{t('inventory.actions.export.title')}
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {exportOpen && exportFile.can ? <ExportColumns kind={kind} filters={{ ...filters, sort, order }} close={() => setExportOpen(false)} /> : null}
    </>
  );
}

function ExportColumns({ kind, filters, close }: { readonly kind: InventoryKind; readonly filters: WorkbookFilters; readonly close: () => void }) {
  const { t } = useTranslation();
  const transfer = useWorkbookDownload(kind);
  const path = `${inventoryPath(kind)}/workbook/exportFields`;
  const request = useListData<{ readonly data: readonly string[] }>(path);
  const [selection, setSelection] = useState<ReadonlySet<string>>();
  const [error, setError] = useState<WorkbookDownloadError>();
  const columns = request.error ? undefined : request.data?.data;
  const selected = selection ?? new Set(columns?.filter((key) => key !== 'assigneeName'));
  async function download() {
    if (!columns) return;
    setError(undefined);
    try {
      await transfer.download('export', { ...filters, columns: columns.filter((key) => selected.has(key)).join(',') });
      close();
    } catch (failure) {
      if (failure instanceof WorkbookDownloadError) setError(failure);
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open && !transfer.busy) close(); }}>
      <DialogContent showCloseButton={!transfer.busy}>
        <DialogHeader>
          <DialogTitle>{t('inventory.exportFile.chooseColumns')}</DialogTitle>
          <DialogDescription>{t('inventory.exportFile.columnsHint')}</DialogDescription>
        </DialogHeader>
        {columns ? <div className='grid gap-2 sm:grid-cols-2'>
          <label className='flex min-h-9 items-center gap-3'>
            <Checkbox checked disabled />{t('inventory.exportFile.recordId')}
          </label>
          {columns.map((key) => <label key={key} className='flex min-h-9 items-center gap-3'>
            <Checkbox checked={selected.has(key)} disabled={transfer.busy} onCheckedChange={(checked) => {
              const next = new Set(selected);
              if (checked) next.add(key); else next.delete(key);
              setSelection(next);
            }} />{t(key === 'assigneeName' ? 'inventory.exportFile.assigneeName' : `inventory.fields.${kind}.${key}`)}
          </label>)}
        </div> : <ReadFeedback identity={path} error={request.error} retry={request.reload} />}
        {error ? <div role='alert' className='text-sm text-destructive'>
          {error.original instanceof ApiClientError && error.original.status === 401 ? <>{t('listFeedback.unauthenticated')} <SignInAgain /></> : t(error.translationKey)}
        </div> : null}
        <DialogFooter>
          <Button type='button' variant='outline' onClick={close} disabled={transfer.busy}>{t('actions.cancel')}</Button>
          <Button type='button' onClick={() => void download()} disabled={!columns || transfer.busy}>
            {t(transfer.busy ? 'inventory.exportFile.downloading' : 'inventory.actions.export.title')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
