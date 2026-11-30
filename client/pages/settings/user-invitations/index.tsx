import { copyText, useApiClient, useToaster } from '@nocobase/app-client';
import { UsersClient } from '@nocobase/app-plugin-users/client';
import type { UserInvitationResult } from '@nocobase/app-plugin-users/client/user-client';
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
import { Button } from '#components/ui/button';
import { Card, CardContent } from '#components/ui/card';
import {
  Field,
  FieldError,
  FieldGroup,
  FieldLabel,
} from '#components/ui/field';
import { Input } from '#components/ui/input';

export default function UserInvitationsPage(): ReactElement {
  const { t } = useTranslation();
  const api = useApiClient();
  const toaster = useToaster();
  const id = useId();
  const [email, setEmail] = useState('');
  const [result, setResult] = useState<UserInvitationResult>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const sendingRef = useRef(false);

  async function invite(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (sendingRef.current) return;
    sendingRef.current = true;
    setBusy(true);
    setFailed(false);
    setResult(undefined);
    try {
      const [invitation] = await new UsersClient(api).invite({
        emails: [email.trim()],
      });
      if (!invitation) {
        setFailed(true);
        return;
      }
      setResult(invitation);
      if (invitation.outcome === 'invited') setEmail('');
    } catch {
      setFailed(true);
    } finally {
      sendingRef.current = false;
      setBusy(false);
    }
  }

  const link = result?.outcome === 'invited' ? result.inviteUrl : undefined;
  const message =
    result?.outcome === 'existingUser'
      ? t('accountInvitations.existingUser')
      : result?.emailSent
        ? t('accountInvitations.emailSent')
        : link
          ? t('accountInvitations.linkOnly')
          : t('accountInvitations.unavailable');

  return (
    <PageContainer>
      <PageHeader
        title={t('accountInvitations.title')}
        description={t('accountInvitations.description')}
      />
      <Card className='max-w-xl'>
        <CardContent className='space-y-4'>
          <form onSubmit={(event) => void invite(event)}>
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${id}-email`}>
                  {t('accountInvitations.email')}
                </FieldLabel>
                <Input
                  id={`${id}-email`}
                  type='email'
                  required
                  value={email}
                  disabled={busy}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </Field>
              {failed && (
                <FieldError>{t('accountInvitations.failed')}</FieldError>
              )}
              <div>
                <PendingButton type='submit' busy={busy}>
                  {t('accountInvitations.submit')}
                </PendingButton>
              </div>
            </FieldGroup>
          </form>
          {result && (
            <p role='status' className='text-sm'>
              {message}
            </p>
          )}
          {link && (
            <Field>
              <FieldLabel htmlFor={`${id}-link`}>
                {t('accountInvitations.link')}
              </FieldLabel>
              <Input
                id={`${id}-link`}
                value={link}
                readOnly
                onFocus={(event) => event.target.select()}
              />
              <div>
                <Button
                  variant='outline'
                  onClick={() => {
                    void copyText(link).then(
                      (copied) => {
                        toaster.show({
                          type: copied ? 'success' : 'error',
                          title: t(
                            copied
                              ? 'accountInvitations.copied'
                              : 'accountInvitations.copyFailed',
                          ),
                        });
                      },
                      () => {
                        toaster.show({
                          type: 'error',
                          title: t('accountInvitations.copyFailed'),
                        });
                      },
                    );
                  }}
                >
                  {t('accountInvitations.copy')}
                </Button>
              </div>
            </Field>
          )}
        </CardContent>
      </Card>
    </PageContainer>
  );
}
