import { ApiClientError, FormFeedback, useToaster } from '@nocobase/app-client';
import { useTranslation } from '@nocobase/i18n/client';
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useOutletContext, useSearchParams } from 'react-router';
import { RouteDialog } from '#components/route-dialog';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '#components/ui/tabs';
import { announceDataChange } from '#hooks/use-data-changes';
import { useListData } from '#hooks/use-list-data';
import { inventory, type InventoryField, type InventoryKind } from '../../../shared/inventory.js';
import { overlayTitle, supportsServerFilter } from './catalog.js';
import { AccessFeedback, OperationDialog, OverlayCancel, ReadFeedback, useInventoryMutation } from './feedback.js';
import { groupInventoryFields, type InventoryFieldGroup, type InventoryFieldGroupId } from './field-groups.js';
import { InventoryInput } from './form-fields.js';
import { fieldDraft, fieldError, fieldValue, inventoryPath, readFilters, recordName, useInventoryAccess, useInventoryRoute, type Draft, type InventoryDetail, type InventoryRecord } from './model.js';
import { InventoryFieldsProvider, useInventoryFields } from './permissions.js';

export default function InventoryEditor() {
  const { kind, id } = useInventoryRoute();
  return <InventoryEditorBody kind={kind} id={id} />;
}

export function NewServerDeployment() {
  return <NewServerResource kind='deployments' />;
}

export function NewServerDocker() {
  return <NewServerResource kind='dockers' />;
}

function NewServerResource({ kind }: { readonly kind: 'deployments' | 'dockers' }) {
  const serverId = useOutletContext<string | undefined>();
  if (!serverId) return <UnavailableServerResource kind={kind} />;
  return <InventoryFieldsProvider kind={kind}><InventoryEditorBody key={serverId} kind={kind} fixedServer={serverId} /></InventoryFieldsProvider>;
}

function UnavailableServerResource({ kind }: { readonly kind: InventoryKind }) {
  const { t } = useTranslation();
  return <RouteDialog title={t(overlayTitle(kind, 'new'))} footer={<OverlayCancel />} />;
}

function InventoryEditorBody({ kind, id, fixedServer }: { readonly kind: InventoryKind; readonly id?: string; readonly fixedServer?: string }) {
  const [params] = useSearchParams();
  const { t } = useTranslation();
  const mode = id ? 'edit' : 'create';
  const permission = useInventoryAccess(kind, mode);
  const view = useInventoryAccess(kind, 'view');
  const path = inventoryPath(kind, id);
  const request = useListData<InventoryDetail>(path, { active: Boolean(id && permission.can && view.can) });
  const allowed = useInventoryFields();
  const record = request.data?.data;
  const title = t(overlayTitle(kind, id ? 'edit' : 'new'));
  const defaultServer = fixedServer ?? (supportsServerFilter(kind) ? readFilters(kind, params).serverId : undefined);

  if (permission.can && view.can && allowed.fields && (!id || (record?.allowedActions?.edit && !request.error))) {
    const fields = inventory[kind].fields.filter(({ key }) => allowed.fields?.[mode].includes(key));
    if (fields.length && (id || inventory[kind].fields.every((field) => !field.required || fields.includes(field)))) {
      return <EditorForm key={`${kind}:${id ?? 'new'}`} kind={kind} fields={fields} record={record} path={path} title={title} defaultServer={defaultServer} lockServer={Boolean(fixedServer)} />;
    }
    return <RouteDialog title={title} footer={<OverlayCancel />}><Alert variant='destructive'><AlertDescription>{t('inventory.errors.noWritableFields')}</AlertDescription></Alert></RouteDialog>;
  }
  return (
    <RouteDialog title={title} footer={<OverlayCancel />}>
      {!permission.can ? <AccessFeedback access={permission} /> : !view.can ? <AccessFeedback access={view} /> :
        !allowed.fields ? <ReadFeedback error={allowed.error} retry={allowed.retry} /> :
        record && !request.error ? <Alert variant='destructive'><AlertDescription>{t('inventory.errors.forbidden')}</AlertDescription></Alert> :
          <ReadFeedback identity={path} error={request.error} retry={request.reload} />}
    </RouteDialog>
  );
}

function groupEditorFields(kind: InventoryKind, fields: readonly InventoryField[]): InventoryFieldGroup[] {
  // 较高的控件按两行计，权限裁剪后较短的表单仍按原顺序直接显示。
  const rows = fields.reduce((total, { type }) => total + (type === 'multiline' || type === 'ips' ? 2 : 1), 0);
  return rows < 8 ? [{ id: 'basic', fields }] : groupInventoryFields(kind, fields);
}

function useEditorFeedback(kind: InventoryKind, groups: readonly InventoryFieldGroup[], draft: Draft, disabled: boolean) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<InventoryFieldGroupId>('basic');
  const active = groups.find(({ id }) => id === selected)?.id ?? groups[0]?.id ?? 'basic';
  const [feedback] = useState(() => new FormFeedback({
    messages: {
      field: t('formFeedback.field'),
      invalid: t('formFeedback.invalid'),
      failed: t('formFeedback.failed'),
      network: t('formFeedback.network'),
      denied: t('formFeedback.denied'),
    },
  }));
  const anchorsRef = useRef(new Map<string, HTMLDivElement>());
  const liveRef = useRef({ groups, active, draft, disabled });
  const revealRef = useRef<{ id: InventoryFieldGroupId; resolve: () => void } | null>(null);
  useLayoutEffect(() => {
    liveRef.current = { groups, active, draft, disabled };
    const pending = revealRef.current;
    if (pending && (pending.id === active || !groups.some(({ id }) => id === pending.id))) {
      revealRef.current = null;
      pending.resolve();
    }
  });

  useLayoutEffect(() => {
    const disposers = inventory[kind].fields.map(({ key }) => {
      const group = () => liveRef.current.groups.find(({ fields }) => fields.some((field) => field.key === key));
      return feedback.register({
        id: key,
        path: () => key,
        value: () => liveRef.current.draft[key],
        anchor: () => anchorsRef.current.get(key) ?? null,
        // InventoryInput labels each native control or picker trigger, including dates.
        control: () => anchorsRef.current.get(key)?.querySelector('label')?.control ?? null,
        accessible: () => Boolean(group()),
        editable: () => !liveRef.current.disabled,
        reveal: () => {
          const id = group()?.id;
          if (!id || id === liveRef.current.active) return;
          // The shared feedback controller focuses only after the new panel is visible.
          // Use the Promise constructor for the app's pre-ES2024 browser targets.
          return new Promise<void>((resolve) => {
            revealRef.current?.resolve();
            revealRef.current = { id, resolve };
            setSelected(id);
          });
        },
      });
    });
    return () => {
      revealRef.current?.resolve();
      revealRef.current = null;
      for (const dispose of disposers) dispose();
    };
  }, [feedback, kind]);

  const { fields: rejected } = useSyncExternalStore(feedback.subscribe, feedback.getSnapshot, feedback.getSnapshot);
  return { active, setSelected, feedback, anchorsRef, rejected };
}

function EditorForm({ kind, fields, record, path, title, defaultServer, lockServer }: {
  readonly kind: InventoryKind; readonly fields: readonly InventoryField[]; readonly record?: InventoryRecord; readonly path: string; readonly title: string; readonly defaultServer?: string; readonly lockServer: boolean;
}) {
  const { t } = useTranslation();
  const toaster = useToaster();
  const [defaults] = useState<Draft>(() => Object.fromEntries(fields.map((field) => [
    field.key, fieldDraft(field, record?.[field.key] ?? (field.key === 'server' ? defaultServer : undefined)),
  ])));
  const [draft, setDraft] = useState(defaults);
  const [adjustingLogo, setAdjustingLogo] = useState(false);
  const [validated, setValidated] = useState(false);
  const [message, setMessage] = useState<string>();
  const mutation = useInventoryMutation(path, path, record ? 'PATCH' : 'POST');
  const disabled = mutation.busy || mutation.lockedInput;
  const groups = useMemo(() => groupEditorFields(kind, fields), [kind, fields]);
  const { active, setSelected, feedback, anchorsRef, rejected } = useEditorFeedback(kind, groups, draft, disabled);
  const showTabs = groups.length > 1;
  const errors = validated ? Object.fromEntries(fields.flatMap((field) => {
    const error = fieldError(kind, field, draft[field.key]);
    return error ? [[field.key, { message: t(`inventory.errors.${error.key}`, { count: error.count }) }]] : [];
  })) : {};

  async function save() {
    if (adjustingLogo) return false;
    setMessage(undefined);
    const values = Object.fromEntries(fields.flatMap((field) => {
      const value = fieldValue(field, draft[field.key]);
      const baseline = fieldValue(field, defaults[field.key]);
      const unchanged = JSON.stringify(value) === JSON.stringify(baseline);
      // Omit untouched optional defaults so the server can apply its own defaults and field permissions.
      return unchanged && (record || !field.required) ? [] : [[field.key, value]];
    }));
    const response = await mutation.run<InventoryDetail, { values: Record<string, unknown> }>({ values }, () => {
      setValidated(true);
      if (fields.some((field) => fieldError(kind, field, draft[field.key]))) return false;
      if (Object.keys(values).length === 0) {
        setMessage(t('inventory.errors.noChanges'));
        return false;
      }
      return true;
    });
    if (!response) return false;
    const changed = inventoryPath(kind, response.data.id);
    announceDataChange({ scopes: [changed], results: { [changed]: response } });
    toaster.show({ type: 'success', title: t('inventory.saved', { name: recordName(kind, response.data, t('inventory.unnamed')) }) });
    return true;
  }

  function renderFields(group: InventoryFieldGroup) {
    return group.fields.map((field) => (
      <div key={field.key} ref={(element) => {
        if (!element) return;
        anchorsRef.current.set(field.key, element);
        return () => { anchorsRef.current.delete(field.key); };
      }}>
        <InventoryInput
          kind={kind}
          field={field}
          value={draft[field.key]}
          error={errors[field.key]?.message ?? rejected.find(({ id }) => id === field.key)?.message}
          disabled={disabled || (lockServer && field.key === 'server')}
          onLogoCropChange={setAdjustingLogo}
          onChange={(value) => {
            feedback.clear(field.key);
            setDraft((previous) => ({ ...previous, [field.key]: value }));
          }}
        />
      </div>
    ));
  }

  return (
    <OperationDialog title={title} className='sm:max-w-lg' mutation={mutation} disabled={adjustingLogo} onSave={save} form={{
      values: () => draft,
      savedValues: defaults,
      validationErrors: errors,
      feedback,
      fieldMessage: (_field, error) => error.reason === 'INVALID_INVENTORY_FIELD' ? t('inventory.errors.invalid') : undefined,
    }} errorContent={mutation.error instanceof ApiClientError && mutation.error.reason === 'INVENTORY_DUPLICATE' ? t('inventory.errors.nameTaken') : undefined}>
      {message ? <p role='alert' className='text-sm text-destructive'>{message}</p> : null}
      {showTabs ? (
        <Tabs value={active} onValueChange={setSelected} className='min-w-0 gap-4'>
          <TabsList aria-label={title} className='max-w-full flex-wrap justify-start gap-1 group-data-horizontal/tabs:h-auto'>
            {groups.map(({ id }) => (
              <TabsTrigger key={id} value={id} type='button' className='h-auto min-h-8 max-w-full flex-none px-2.5 whitespace-normal wrap-anywhere'>
                {t(`inventory.editor.tabs.${id}`)}
              </TabsTrigger>
            ))}
          </TabsList>
          {groups.map((group) => (
            <TabsContent key={group.id} value={group.id} keepMounted className='space-y-4'>
              {renderFields(group)}
            </TabsContent>
          ))}
        </Tabs>
      ) : groups.flatMap(renderFields)}
    </OperationDialog>
  );
}
