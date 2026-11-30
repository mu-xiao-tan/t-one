import { APIError, createAuthMiddleware } from 'better-auth/api';
import { imageSize } from 'image-size';
import {
  jpegThumbnailPrefix,
  thumbnailPixels,
} from '../../shared/thumbnail-image.js';

// Check the decoded bytes, not just the data URL's claimed type or dimensions.
export function isJpegThumbnail(image: unknown, maxLength: number): boolean {
  if (
    typeof image !== 'string' ||
    image.length > maxLength ||
    !image.startsWith(jpegThumbnailPrefix)
  )
    return false;

  const encoded = image.slice(jpegThumbnailPrefix.length);
  const bytes = Buffer.from(encoded, 'base64');
  if (
    bytes.at(-2) !== 0xff ||
    bytes.at(-1) !== 0xd9 ||
    bytes.toString('base64') !== encoded
  )
    return false;
  try {
    const { type, width, height } = imageSize(bytes);
    return (
      type === 'jpg' && width === thumbnailPixels && height === thumbnailPixels
    );
  } catch {
    return false;
  }
}

// 头像只持久化为有界缩略图，沿用 Better Auth 的会话、账号行和审计，不保留原图或临时上传。
export const validateAvatarUpdate = createAuthMiddleware(async (context) => {
  if (context.path !== '/update-user') return;
  const body: unknown = context.body;
  if (!body || typeof body !== 'object' || !('image' in body)) return;
  const { image } = body;
  if (image === undefined || image === null) return;

  if (isJpegThumbnail(image, jpegThumbnailPrefix.length + 64 * 1024)) return;
  throw new APIError('BAD_REQUEST', {
    code: 'INVALID_AVATAR_IMAGE',
    message: 'The avatar must be a 192 × 192 JPEG thumbnail.',
  });
});
