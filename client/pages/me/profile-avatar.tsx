import { getAvatarInitials, useToaster } from '@nocobase/app-client';
import { useAuthentication } from '@nocobase/app-plugin-authentication/client';
import { useTranslation } from '@nocobase/i18n/client';
import { useRef, useState, type ChangeEvent, type ReactElement } from 'react';

import { PendingButton } from '#components/pending-button';
import { ThumbnailCrop } from '#components/thumbnail-crop';
import {
  thumbnailFileTypes,
  useThumbnailFile,
} from '#components/thumbnail-file';
import { Button } from '#components/ui/button';
import { Card, CardContent } from '#components/ui/card';
import { FieldDescription, FieldError } from '#components/ui/field';

export function ProfileAvatar({
  image,
  name,
}: {
  image?: string | null;
  name: string;
}): ReactElement {
  const { t } = useTranslation();
  const { client, refresh } = useAuthentication();
  const toaster = useToaster();
  const fileRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { source, select, close } = useThumbnailFile();
  const removingRef = useRef(false);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<'image' | 'save'>();
  const [failedImage, setFailedImage] = useState<string>();

  function selectImage(event: ChangeEvent<HTMLInputElement>): void {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (file) setError(select(file) ? undefined : 'image');
  }

  function closeCrop(): void {
    close();
    triggerRef.current?.focus();
  }

  async function saveAvatar(value: string | null): Promise<void> {
    const result = await client.updateUser({ image: value });
    if (result.error)
      throw new Error('Avatar update rejected', { cause: result.error });
    toaster.show({ type: 'success', title: t('profile.avatarSaved') });
    await refresh();
  }

  async function removeAvatar(): Promise<void> {
    if (removingRef.current) return;
    removingRef.current = true;
    setRemoving(true);
    setError(undefined);
    try {
      triggerRef.current?.focus();
      await saveAvatar(null);
    } catch {
      setError('save');
    } finally {
      removingRef.current = false;
      setRemoving(false);
    }
  }

  return (
    <Card className='max-w-xl'>
      <CardContent className='space-y-4'>
        <h2 className='font-medium'>{t('profile.avatar')}</h2>
        <div className='flex items-center gap-4'>
          <div className='grid size-16 shrink-0 place-items-center overflow-hidden rounded-full bg-muted text-lg font-medium text-muted-foreground'>
            {image && image !== failedImage ? (
              <img
                src={image}
                alt=''
                className='size-full object-cover'
                onError={() => setFailedImage(image)}
              />
            ) : (
              getAvatarInitials(name, { cjk: true })
            )}
          </div>
          <div className='min-w-0 space-y-2'>
            <input
              type='file'
              ref={fileRef}
              aria-label={t('profile.changeAvatar')}
              accept={thumbnailFileTypes.join(',')}
              className='hidden'
              onChange={selectImage}
            />
            <div className='flex flex-wrap items-center gap-2'>
              <Button
                type='button'
                ref={triggerRef}
                variant='outline'
                disabled={removing}
                onClick={() => fileRef.current?.click()}
              >
                {t('profile.changeAvatar')}
              </Button>
              {image && (
                <PendingButton
                  type='button'
                  variant='ghost'
                  busy={removing}
                  onClick={() => void removeAvatar()}
                >
                  {t('profile.removeAvatar')}
                </PendingButton>
              )}
            </div>
            <FieldDescription>{t('profile.avatarHint')}</FieldDescription>
          </div>
        </div>
        {error && (
          <FieldError>
            {t(
              error === 'image'
                ? 'profile.invalidImage'
                : 'profile.avatarFailed',
            )}
          </FieldError>
        )}
      </CardContent>
      {source && (
        <ThumbnailCrop
          purpose='avatar'
          source={source}
          onClose={closeCrop}
          onSave={saveAvatar}
          finalFocus={triggerRef}
        />
      )}
    </Card>
  );
}
