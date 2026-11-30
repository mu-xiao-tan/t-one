import { useTranslation } from '@nocobase/i18n/client';
import { useRef, useState } from 'react';
import { ThumbnailCrop } from '#components/thumbnail-crop';
import {
  thumbnailFileTypes,
  useThumbnailFile,
} from '#components/thumbnail-file';
import { Button } from '#components/ui/button';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '#components/ui/field';
import { Input } from '#components/ui/input';
import {
  isProviderLogoThumbnail,
  providerLogoSource,
} from '../../../shared/provider-logo-url.js';
import { ProviderLogoImage } from './provider-links.js';

interface ProviderLogoFieldProps {
  readonly id: string;
  readonly label: string;
  readonly value: string;
  readonly disabled?: boolean;
  readonly error?: string;
  readonly onChange: (value: string) => void;
  readonly onCropChange: (active: boolean) => void;
}

export function ProviderLogoField({
  id,
  label,
  value,
  disabled,
  error,
  onChange,
  onCropChange,
}: ProviderLogoFieldProps) {
  const { t } = useTranslation();
  const picker = useThumbnailFile();
  const fileRef = useRef<HTMLInputElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [invalidFile, setInvalidFile] = useState(false);
  const [editingUrl, setEditingUrl] = useState(false);
  const text = value.trim();
  const uploaded = isProviderLogoThumbnail(text);
  const preview =
    uploaded || !editingUrl ? providerLogoSource(text) : undefined;
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  function closeCrop() {
    picker.close();
    onCropChange(false);
    triggerRef.current?.focus();
  }

  return (
    <Field data-invalid={Boolean(error) || undefined}>
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <Input
        id={id}
        name='logoUrl'
        type='url'
        value={uploaded ? '' : value}
        disabled={disabled}
        aria-describedby={error ? `${hintId} ${errorId}` : hintId}
        aria-invalid={Boolean(error) || undefined}
        onFocus={() => setEditingUrl(true)}
        onBlur={() => setEditingUrl(false)}
        readOnly={Boolean(picker.source)}
        onChange={(event) => {
          setInvalidFile(false);
          onChange(event.currentTarget.value);
        }}
      />
      <FieldDescription id={hintId}>
        {t(
          uploaded
            ? 'inventory.providerLogo.uploaded'
            : 'inventory.providerLogo.hint',
        )}
      </FieldDescription>
      <input
        type='file'
        ref={fileRef}
        aria-label={t('inventory.providerLogo.pick')}
        className='hidden'
        disabled={disabled}
        accept={thumbnailFileTypes.join(',')}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          if (!file) return;
          const accepted = picker.select(file);
          setInvalidFile(!accepted);
          if (accepted) onCropChange(true);
        }}
      />
      <div className='flex flex-wrap items-center gap-2'>
        {preview && (
          <ProviderLogoImage
            key={preview}
            src={preview}
            previewLabel={t('inventory.providerLogo.preview')}
          />
        )}
        <Button
          type='button'
          ref={triggerRef}
          variant='outline'
          disabled={disabled}
          onClick={() => fileRef.current?.click()}
        >
          {t(
            text
              ? 'inventory.providerLogo.replace'
              : 'inventory.providerLogo.pick',
          )}
        </Button>
        {text && !picker.source && (
          <Button
            type='button'
            variant='ghost'
            disabled={disabled}
            onClick={() => {
              setInvalidFile(false);
              triggerRef.current?.focus();
              onChange('');
            }}
          >
            {t('inventory.providerLogo.remove')}
          </Button>
        )}
      </div>
      {picker.source && (
        <ThumbnailCrop
          key={picker.source}
          purpose='logo'
          source={picker.source}
          onSave={onChange}
          onClose={closeCrop}
        />
      )}
      {invalidFile && <FieldError>{t('profile.invalidImage')}</FieldError>}
      {error && <FieldError id={errorId}>{error}</FieldError>}
    </Field>
  );
}
