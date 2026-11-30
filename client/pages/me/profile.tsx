import { useToaster } from '@nocobase/app-client';
import {
  useAuthentication,
  type AuthClient,
} from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import {
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactElement,
} from 'react';

import { PageContainer } from '#components/page-container';
import { PageHeader } from '#components/page-header';
import { PendingButton } from '#components/pending-button';
import { Card, CardContent } from '#components/ui/card';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '#components/ui/field';
import { Input } from '#components/ui/input';
import { ProfileAvatar } from './profile-avatar.js';

type User = AuthClient['$Infer']['Session']['user'];

export default function ProfilePage(): ReactElement {
  const { session } = useAuthentication();
  const { t } = useTranslation();
  return (
    <PageContainer>
      <PageHeader
        title={t('profile.title')}
        description={t('profile.description')}
      />
      {session && <ProfileForm key={session.user.id} user={session.user} />}
      {session && (
        <ProfileAvatar
          key={session.user.id}
          image={session.user.image}
          name={session.user.name}
        />
      )}
    </PageContainer>
  );
}

function ProfileForm({ user }: { user: User }): ReactElement {
  const { t } = useTranslation();
  const { client, refresh } = useAuthentication();
  const toaster = useToaster();
  const id = useId();
  const [name, setName] = useState(user.name);
  const [invalid, setInvalid] = useState(false);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const savingRef = useRef(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const dirty = name.trim() !== user.name;

  async function save(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (savingRef.current || !dirty) return;
    setFailed(false);
    const displayName = name.trim();
    if (!displayName) {
      setInvalid(true);
      nameRef.current?.focus();
      return;
    }
    setInvalid(false);
    savingRef.current = true;
    setBusy(true);
    try {
      const result = await client.updateUser({ name: displayName });
      if (result.error) {
        setFailed(true);
        return;
      }
      setName(displayName);
      toaster.show({ type: 'success', title: t('profile.saved') });
      await refresh();
    } catch {
      setFailed(true);
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Card className='max-w-xl'>
      <CardContent>
        <form noValidate onSubmit={(event) => void save(event)}>
          <FieldGroup>
            <Field data-invalid={invalid}>
              <FieldLabel htmlFor={`${id}-name`}>
                {t('profile.name')}
              </FieldLabel>
              <Input
                autoComplete='name'
                ref={nameRef}
                id={`${id}-name`}
                value={name}
                disabled={busy}
                required
                aria-invalid={invalid}
                aria-describedby={invalid ? `${id}-name-error` : undefined}
                onChange={(event) => {
                  setName(event.target.value);
                  if (invalid) setInvalid(false);
                }}
              />
              {invalid && (
                <FieldError id={`${id}-name-error`}>
                  {t('profile.nameRequired')}
                </FieldError>
              )}
            </Field>
            {failed && <FieldError>{t('profile.failed')}</FieldError>}
            <div>
              <PendingButton type='submit' busy={busy} disabled={!dirty}>
                {t('actions.save')}
              </PendingButton>
            </div>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  );
}
