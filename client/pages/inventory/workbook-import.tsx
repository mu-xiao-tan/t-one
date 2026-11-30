import { ApiClientError, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { Download } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { PendingButton } from '#components/pending-button';
import { RouteDialog } from '#components/route-dialog';
import { Field, FieldDescription, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { announceDataChange } from '#hooks/use-data-changes';
import type { InventoryKind } from '../../../shared/inventory.js';
import { AccessFeedback, OperationDialog, OverlayCancel, useInventoryMutation } from './feedback.js';
import { inventoryPath, useInventoryAccess, useInventoryRoute, workbookMime } from './model.js';
import { useWorkbookDownload, WorkbookDownloadError } from './workbook.js';

const maxFileSize = 4 * 1024 * 1024;
type FileState = { readonly file: File; readonly base64?: string; readonly invalid?: boolean };

export default function InventoryWorkbookImport() {
  const { kind } = useInventoryRoute();
  const { t } = useTranslation();
  const access = useInventoryAccess(kind, 'import');
  const title = t('inventory.importFile.title');
  return access.can ? <WorkbookImportForm kind={kind} title={title} /> : (
    <RouteDialog title={title} footer={<OverlayCancel />}><AccessFeedback access={access} /></RouteDialog>
  );
}

function WorkbookImportForm({ kind, title }: { readonly kind: InventoryKind; readonly title: string }) {
  const { t } = useTranslation();
  const toaster = useToaster();
  const download = useWorkbookDownload(kind);
  const [downloadError, setDownloadError] = useState<WorkbookDownloadError>();
  const [state, setState] = useState<FileState>();
  const activeReader = useRef<FileReader | null>(null);
  const id = useId();
  const path = `${inventoryPath(kind)}/workbook/import`;
  const mutation = useInventoryMutation(path, path);
  useEffect(() => () => activeReader.current?.abort(), []);

  function select(file?: File) {
    activeReader.current?.abort();
    activeReader.current = null;
    if (!file) {
      setState(undefined);
      return;
    }
    if (!/\.xlsx$/iu.test(file.name) || file.size === 0 || file.size > maxFileSize) {
      setState({ file, invalid: true });
      return;
    }
    setState({ file });
    const reader = new FileReader();
    activeReader.current = reader;
    reader.addEventListener('load', () => {
      if (activeReader.current !== reader) return;
      activeReader.current = null;
      const result = typeof reader.result === 'string' ? reader.result : '';
      const base64 = result.slice(result.indexOf(',') + 1);
      setState(base64 ? { file, base64 } : { file, invalid: true });
    });
    reader.addEventListener('error', () => {
      if (activeReader.current !== reader) return;
      activeReader.current = null;
      setState({ file, invalid: true });
    });
    reader.readAsDataURL(file);
  }

  async function save() {
    if (!state?.base64) return false;
    const response = await mutation.run<{ data: { count: number } }, { base64: string }>({ base64: state.base64 });
    if (!response) return false;
    announceDataChange({ scopes: [inventoryPath(kind)] });
    toaster.show({ type: 'success', title: t('inventory.importFile.saved', { count: response.data.count }) });
    return true;
  }

  let errorContent: string | undefined;
  if (mutation.error instanceof ApiClientError) {
    if (mutation.error.reason === 'BODY_TOO_LARGE' || mutation.error.status === 413) errorContent = t('inventory.importFile.invalid');
    if (mutation.error.reason === 'INVALID_WORKBOOK') {
      const payload = mutation.error.payload;
      const body = payload && typeof payload === 'object' ? payload as { error?: { metadata?: { row?: unknown } }; metadata?: { row?: unknown } } : undefined;
      const row = body?.error?.metadata?.row ?? body?.metadata?.row;
      errorContent = typeof row === 'number' && Number.isSafeInteger(row) ? t('inventory.importFile.invalidRow', { row }) : t('inventory.importFile.parseFailed');
    }
  }

  return (
    <OperationDialog title={title} description={t('inventory.importFile.guidance')} action={t('inventory.importFile.submit')} mutation={mutation} onSave={save} disabled={!state?.base64} errorContent={errorContent} form={{ values: () => state?.file, savedValues: undefined }}>
      <div>
        <PendingButton type='button' variant='outline' busy={download.busy} disabled={mutation.busy} pendingLabel={t('inventory.exportFile.downloading')} onClick={() => {
          setDownloadError(undefined);
          void download.download('template').catch((failure: unknown) => {
            if (failure instanceof WorkbookDownloadError) setDownloadError(failure);
          });
        }}><Download aria-hidden='true' />{t('inventory.importFile.template')}</PendingButton>
      </div>
      {downloadError ? <p className='text-sm text-destructive' role='alert'>{t(downloadError.translationKey)}</p> : null}
      <Field data-invalid={state?.invalid || undefined}>
        <FieldLabel htmlFor={id}>{t('inventory.importFile.file')}</FieldLabel>
        <Input id={id} type='file' name='base64' accept={`.xlsx,${workbookMime}`} aria-invalid={state?.invalid || undefined} disabled={mutation.busy || mutation.lockedInput} onChange={(event) => select(event.target.files?.[0])} />
        {state?.file ? <FieldDescription className='wrap-anywhere'>{t('inventory.importFile.selected', { name: state.file.name })}</FieldDescription> : null}
        {state?.invalid ? <FieldError>{t('inventory.importFile.invalid')}</FieldError> : null}
      </Field>
    </OperationDialog>
  );
}
