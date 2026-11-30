import { useTranslation } from '@nocobase/i18n/client';
import { useId, useRef, useState, type ReactElement } from 'react';
import Cropper, { type Area } from 'react-easy-crop';
import 'react-easy-crop/react-easy-crop.css';

import {
  jpegThumbnailPrefix,
  thumbnailPixels,
} from '../../shared/thumbnail-image.js';
import { maxProviderLogoThumbnailLength } from '../../shared/provider-logo-url.js';

import { PendingButton } from '#components/pending-button';
import { Button } from '#components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '#components/ui/dialog';
import { FieldError } from '#components/ui/field';

type ThumbnailCropProps = {
  readonly source: string;
  readonly onClose: () => void;
  readonly onSave: (image: string) => void | Promise<void>;
} & (
  | {
      readonly purpose: 'avatar';
      readonly finalFocus: React.RefObject<HTMLButtonElement | null>;
    }
  | { readonly purpose: 'logo' }
);

export function ThumbnailCrop(props: ThumbnailCropProps): ReactElement {
  const { purpose, source, onClose, onSave } = props;
  const isLogo = purpose === 'logo';
  const { t } = useTranslation();
  const titleId = useId();
  const zoomId = useId();
  const [fit, setFit] = useState(isLogo);
  const [crop, setCrop] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'image' | 'save'>();
  const areaRef = useRef<Area>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const fitImageRef = useRef<HTMLImageElement>(null);
  const savingRef = useRef(false);

  async function save(): Promise<void> {
    const image = fit ? fitImageRef.current : imageRef.current;
    if (savingRef.current || !image?.naturalWidth) return;
    const area = areaRef.current;
    if (!fit && !area) return;
    savingRef.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = thumbnailPixels;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Canvas unavailable');
      if (isLogo) {
        // JPEG has no alpha. Match the light backdrop in the preview, including for transparent artwork.
        context.fillStyle = '#fff';
        context.fillRect(0, 0, thumbnailPixels, thumbnailPixels);
      }
      if (fit) {
        const scale =
          thumbnailPixels / Math.max(image.naturalWidth, image.naturalHeight);
        const width = image.naturalWidth * scale;
        const height = image.naturalHeight * scale;
        context.drawImage(
          image,
          (thumbnailPixels - width) / 2,
          (thumbnailPixels - height) / 2,
          width,
          height,
        );
      } else if (area) {
        context.drawImage(
          image,
          area.x,
          area.y,
          area.width,
          area.height,
          0,
          0,
          thumbnailPixels,
          thumbnailPixels,
        );
      }
      let thumbnail = canvas.toDataURL('image/jpeg', 0.85);
      if (isLogo) {
        for (const quality of [0.75, 0.6, 0.45]) {
          if (thumbnail.length <= maxProviderLogoThumbnailLength) break;
          thumbnail = canvas.toDataURL('image/jpeg', quality);
        }
        if (thumbnail.length > maxProviderLogoThumbnailLength)
          throw new Error('Thumbnail exceeds the logo size limit');
      }
      if (!thumbnail.startsWith(jpegThumbnailPrefix))
        throw new Error('JPEG conversion failed');
      await onSave(thumbnail);
      onClose();
    } catch {
      setError('save');
    } finally {
      savingRef.current = false;
      setBusy(false);
    }
  }

  function changeFit(): void {
    setFit(!fit);
    setReady(false);
    setError(undefined);
    setCrop({ x: 0, y: 0 });
    setZoom(1);
    areaRef.current = null;
  }

  function failedImage(): void {
    setReady(false);
    setError('image');
  }

  const editor = (
    <div className='flex flex-col gap-3'>
      <div
        className={`relative overflow-hidden rounded-lg ${isLogo ? 'mx-auto aspect-square w-full max-w-48' : 'h-[min(16rem,43dvh)] bg-muted'}`}
        style={isLogo ? { backgroundColor: '#fff' } : undefined}
        aria-busy={busy}
        inert={busy}
      >
        {fit ? (
          <img
            ref={fitImageRef}
            src={source}
            alt={t('inventory.providerLogo.preview')}
            className='size-full object-contain'
            onLoad={() => setReady(true)}
            onError={failedImage}
          />
        ) : (
          <Cropper
            image={source}
            crop={crop}
            zoom={zoom}
            aspect={1}
            cropShape={isLogo ? 'rect' : 'round'}
            zoomWithScroll={false}
            showGrid={false}
            disableAutomaticStylesInjection
            onCropChange={setCrop}
            onZoomChange={setZoom}
            onCropAreaChange={(_, area) => {
              areaRef.current = area;
            }}
            onCropComplete={(_, area) => {
              areaRef.current = area;
              setReady(true);
            }}
            setImageRef={(ref) => {
              imageRef.current = ref.current;
            }}
            mediaProps={{ alt: '', onError: failedImage }}
            cropperProps={{
              role: 'group',
              'aria-label': t(
                isLogo ? 'inventory.providerLogo.cropArea' : 'profile.cropArea',
              ),
            }}
            classes={{
              cropAreaClassName:
                'focus-visible:outline-2 focus-visible:outline-ring',
            }}
          />
        )}
      </div>
      {fit ? null : (
        <div className='flex items-center gap-3'>
          <label htmlFor={zoomId}>{t('profile.zoom')}</label>
          <input
            id={zoomId}
            className='h-9 min-w-0 flex-1 accent-primary'
            type='range'
            min={1}
            max={3}
            step={0.01}
            value={zoom}
            disabled={!ready || busy}
            onChange={(event) => setZoom(event.currentTarget.valueAsNumber)}
          />
        </div>
      )}
      {error && (
        <FieldError>
          {t(
            error === 'image'
              ? 'profile.invalidImage'
              : isLogo
                ? 'inventory.providerLogo.failed'
                : 'profile.avatarFailed',
          )}
        </FieldError>
      )}
    </div>
  );

  const cancel = (
    <Button type='button' variant='outline' disabled={busy} onClick={onClose}>
      {t(isLogo ? 'inventory.providerLogo.cancel' : 'actions.cancel')}
    </Button>
  );
  const confirm = (
    <PendingButton
      type='button'
      busy={busy}
      disabled={!ready}
      onClick={() => void save()}
    >
      {t(isLogo ? 'inventory.providerLogo.useImage' : 'profile.saveAvatar')}
    </PendingButton>
  );

  if (isLogo) {
    return (
      <section
        className='flex flex-col gap-3 rounded-lg border border-border p-3'
        aria-labelledby={titleId}
      >
        <h3 className='font-medium' id={titleId}>
          {t('inventory.providerLogo.adjust')}
        </h3>
        {editor}
        <div className='flex flex-wrap items-center justify-end gap-2'>
          <Button
            type='button'
            variant='outline'
            disabled={!ready || busy}
            onClick={changeFit}
          >
            {t(
              fit
                ? 'inventory.providerLogo.crop'
                : 'inventory.providerLogo.fit',
            )}
          </Button>
          {cancel}
          {confirm}
        </div>
      </section>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !savingRef.current) onClose();
      }}
    >
      <DialogContent finalFocus={props.finalFocus} showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t('profile.cropTitle')}</DialogTitle>
          <DialogDescription>{t('profile.cropHint')}</DialogDescription>
        </DialogHeader>
        {editor}
        <DialogFooter>
          {cancel}
          {confirm}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
