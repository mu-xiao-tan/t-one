import { jpegThumbnailPrefix } from './thumbnail-image.js';

export const maxProviderLogoUrlLength = 2048;
// Excel text cells are limited to 32,767 characters, including the data URL prefix.
export const maxProviderLogoThumbnailLength = 32_000;

export function isProviderLogoUrl(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > maxProviderLogoUrlLength ||
      !/^https:\/\/[^/\\?#\s@]+(?:[/?#]|$)/iu.test(value) || /[\\\s]/u.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch {
    return false;
  }
}

export function isProviderLogoThumbnail(value: string): boolean {
  return value.length > jpegThumbnailPrefix.length && value.length <= maxProviderLogoThumbnailLength &&
    value.startsWith(jpegThumbnailPrefix);
}

export function providerLogoSource(value: unknown): string | undefined {
  return typeof value === 'string' && (isProviderLogoThumbnail(value) || isProviderLogoUrl(value)) ? value : undefined;
}
