import { ApiClientError, useApiClient, useToaster } from '@nocobase/app-client';
import { useCan } from '@nocobase/app-plugin-authorization/client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';
import { PendingButton } from '#components/pending-button';
import { Alert, AlertDescription } from '#components/ui/alert';
import { Button } from '#components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '#components/ui/card';
import { Field, FieldError, FieldLabel } from '#components/ui/field';
import { Input } from '#components/ui/input';
import { Switch } from '#components/ui/switch';
import { useListData } from '#hooks/use-list-data';
import { usePageLeave } from '../../../routing/route-leave-boundary.js';
import { SettingsError, SettingsLoading } from '../shared.js';
import { SettingsModulePage } from '../settings-module-page.js';
import {
  draftRules,
  maxReminderRules,
  newRule,
  remindersApi,
  sameRules,
  validateRules,
  validTimezone,
  type DraftRule,
  type ReminderKind,
  type ReminderPolicyInput,
  type ReminderPolicyView,
  type WithData,
} from './model.js';
import { reminderSettingsResource } from './routes.js';
import { RulesEditor } from './rules-editor.js';
import { StaffPicker } from './staff-picker.js';

const policyPath = `${remindersApi}/policy`;

export default function InventoryReminderSettings(): ReactElement {
  const { t } = useTranslation();
  const read = useListData<WithData<ReminderPolicyView>>(policyPath);
  const configure = useCan({ resource: reminderSettingsResource, action: 'configure' });
  const [selected, setSelected] = useState<ReminderKind>('servers');
  return (
    <SettingsModulePage description={t('inventoryReminders.description')}>
      {read.error ? <SettingsError error={read.error} retry={read.reload} /> : null}
      {read.loading ? <SettingsLoading /> : null}
      {!read.loading && !read.error && read.data ? (
        <PolicyEditor
          key={read.data.data.revision ?? 'first'}
          saved={read.data.data}
          canConfigure={configure.can}
          reload={read.reload}
          onSaved={read.replaceData}
          selected={selected}
          onSelect={setSelected}
        />
      ) : null}
    </SettingsModulePage>
  );
}

type Failure =
  | 'conflict'
  | 'emailUnavailable'
  | 'staffUnavailable'
  | 'invalidPolicy'
  | 'saveFailed';

function PolicyEditor({
  saved,
  canConfigure,
  onSaved,
  reload,
  selected,
  onSelect,
}: {
  saved: ReminderPolicyView;
  canConfigure: boolean;
  onSaved: (data: WithData<ReminderPolicyView>) => void;
  reload: () => void;
  selected: ReminderKind;
  onSelect: (kind: ReminderKind) => void;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToaster();
  const api = useApiClient();
  const id = useId();
  const [original] = useState(() => draftRules(saved.rules));
  const [rules, setRules] = useState(original);
  const [enabled, setEnabled] = useState(saved.enabled);
  const [timezone, setTimezone] = useState(saved.timezone);
  const [receivers, setReceivers] = useState(saved.receivers);
  const [emailAvailable, setEmailAvailable] = useState(saved.emailAvailable);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure>();
  const [attempted, setAttempted] = useState(false);
  const [focusRequest, setFocusRequest] = useState<{ id: string }>();
  const nextIdRef = useRef(Math.max(original.servers.length, original.domains.length));
  const submissionRef = useRef(false);
  const savedReceivers = saved.receivers;
  const receiversChanged = receivers?.length !== savedReceivers?.length ||
    (receivers?.some((receiver, index) => receiver !== savedReceivers?.[index]) ?? false);
  const dirty = canConfigure && (
    enabled !== saved.enabled || timezone !== saved.timezone ||
    !sameRules(rules, original) || receiversChanged
  );
  const leave = usePageLeave(dirty, busy);
  const disabled = !canConfigure || busy;
  const validation = attempted ? validateRules(rules, saved.rules, emailAvailable) : undefined;
  const zone = timezone.trim();
  const invalidZone = attempted && !validTimezone(zone);
  const noRules = enabled && rules.servers.length === 0 && rules.domains.length === 0;
  const localError = attempted && (
    noRules ? 'noRules' : invalidZone || validation?.invalidKind ? 'checkFields' : undefined
  );

  useLayoutEffect(() => {
    if (focusRequest) document.getElementById(focusRequest.id)?.focus();
  }, [focusRequest]);

  function clearFailure() {
    setFailure((previous) => previous === 'conflict' ? previous : undefined);
  }

  function changeRule(
    kind: ReminderKind,
    rowId: number,
    patch: Partial<Omit<DraftRule, 'id'>>,
  ) {
    setRules((previous) => ({
      ...previous,
      [kind]: previous[kind].map((row) => row.id === rowId ? { ...row, ...patch } : row),
    }));
    clearFailure();
  }

  function addRule(kind: ReminderKind) {
    if (rules[kind].length >= maxReminderRules) return;
    const row = newRule(rules[kind], nextIdRef.current++);
    setRules((previous) => ({ ...previous, [kind]: [...previous[kind], row] }));
    setFocusRequest({ id: `${id}-${kind}-${row.id}-direction` });
    clearFailure();
  }

  function removeRule(kind: ReminderKind, rowId: number) {
    const rows = rules[kind];
    const index = rows.findIndex((row) => row.id === rowId);
    const nextRow = rows[index + 1] ?? rows[index - 1];
    setRules((previous) => ({ ...previous, [kind]: previous[kind].filter((row) => row.id !== rowId) }));
    setFocusRequest({ id: nextRow ? `${id}-${kind}-${nextRow.id}-direction` : `${id}-${kind}-add` });
    clearFailure();
  }

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!dirty || submissionRef.current || failure === 'conflict') return;
    const { rules: validRules, errors, invalidKind } =
      validation ?? validateRules(rules, saved.rules, emailAvailable);
    const zoneIsValid = attempted ? !invalidZone : validTimezone(zone);
    if (invalidKind || !zoneIsValid || noRules) {
      setAttempted(true);
      clearFailure();
      if (invalidKind) {
        const firstRow = rules[invalidKind].find((row) => errors[invalidKind][row.id]);
        onSelect(invalidKind);
        if (firstRow) setFocusRequest({ id: `${id}-${invalidKind}-${firstRow.id}` });
      } else {
        setFocusRequest({ id: !zoneIsValid ? `${id}-zone` : `${id}-${selected}-add` });
      }
      return;
    }
    const body: ReminderPolicyInput = {
      enabled,
      timezone: zone,
      rules: validRules,
      revision: saved.revision,
      ...(receivers === null ? {} : { receivers }),
    };
    submissionRef.current = true;
    setBusy(true);
    setFailure(undefined);
    try {
      const response = await api.request<WithData<ReminderPolicyView>, ReminderPolicyInput>({
        path: policyPath,
        method: 'PUT',
        json: body,
      });
      onSaved(response);
      toast.show({ type: 'success', title: t('inventoryReminders.saved') });
    } catch (error) {
      const reason = error instanceof ApiClientError ? error.reason : '';
      if (reason === 'REMINDER_EMAIL_UNAVAILABLE') {
        setEmailAvailable(false);
        setAttempted(true);
      }
      setFailure(reason === 'REMINDER_POLICY_CHANGED' ? 'conflict'
        : reason === 'REMINDER_EMAIL_UNAVAILABLE' ? 'emailUnavailable'
        : reason === 'REMINDER_STAFF_UNAVAILABLE' ? 'staffUnavailable'
        : error instanceof ApiClientError && error.status === 400 ? 'invalidPolicy' : 'saveFailed');
    } finally {
      submissionRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader className='border-b bg-muted/30 pb-4'>
        <CardTitle className='text-base font-semibold'>{t('inventoryReminders.general')}</CardTitle>
        <CardDescription>{t('inventoryReminders.policyHint')}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className='flex min-w-0 max-w-5xl flex-col gap-5'
          noValidate
          onSubmit={(event) => void save(event)}
        >
          {localError ? (
            <Alert variant='destructive'>
              <AlertDescription>{t(`inventoryReminders.errors.${localError}`)}</AlertDescription>
            </Alert>
          ) : null}
          <Field orientation='horizontal' data-disabled={disabled}>
            <Switch
              id={`${id}-enabled`}
              checked={enabled}
              disabled={disabled}
              onCheckedChange={(value) => {
                setEnabled(value);
                clearFailure();
              }}
            />
            <FieldLabel htmlFor={`${id}-enabled`}>{t('inventoryReminders.enabled')}</FieldLabel>
          </Field>
          <Field className='max-w-sm' data-invalid={invalidZone} data-disabled={disabled}>
            <FieldLabel htmlFor={`${id}-zone`}>{t('inventoryReminders.zone')}</FieldLabel>
            <Input
              id={`${id}-zone`}
              value={timezone}
              onChange={(event) => {
                setTimezone(event.target.value);
                clearFailure();
              }}
              disabled={disabled}
              aria-invalid={invalidZone}
              aria-describedby={invalidZone ? `${id}-zone-error` : undefined}
              required
              maxLength={80}
              placeholder='Asia/Shanghai'
            />
            {invalidZone ? (
              <FieldError id={`${id}-zone-error`}>{t('inventoryReminders.errors.invalidZone')}</FieldError>
            ) : null}
          </Field>
          <RulesEditor
            id={id}
            selected={selected}
            onSelect={onSelect}
            rules={rules}
            savedRules={saved.rules}
            emailAvailable={emailAvailable}
            errors={validation?.errors}
            canConfigure={canConfigure}
            disabled={disabled}
            onChange={changeRule}
            onRemove={removeRule}
            onAdd={addRule}
          />
          {receivers !== null ? (
            <StaffPicker
              selected={receivers}
              editable={!disabled}
              onChange={(value) => {
                setReceivers(value);
                clearFailure();
              }}
            />
          ) : (
            <section className='space-y-2 border-t pt-5' aria-labelledby={`${id}-staff-title`}>
              <h3 id={`${id}-staff-title`} className='text-base font-semibold'>{t('inventoryReminders.staff')}</h3>
              <p className='text-sm text-muted-foreground'>{t('inventoryReminders.staffRestricted')}</p>
            </section>
          )}
          {failure ? (
            <Alert variant='destructive'>
              <AlertDescription className='flex flex-wrap items-center gap-2'>
                {t(`inventoryReminders.errors.${failure}`)}
                {failure === 'conflict' ? (
                  <Button
                    variant='outline'
                    size='sm'
                    type='button'
                    onClick={() => {
                      void Promise.resolve(leave.guard()).then((discard) => {
                        if (discard) reload();
                      });
                    }}
                  >
                    {t('inventoryReminders.reload')}
                  </Button>
                ) : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {canConfigure ? (
            <div>
              <PendingButton
                type='submit'
                busy={busy}
                disabled={!dirty || failure === 'conflict'}
              >
                {t('inventoryReminders.save')}
              </PendingButton>
            </div>
          ) : null}
          {leave.dialog}
        </form>
      </CardContent>
    </Card>
  );
}
