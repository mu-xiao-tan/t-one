export const hostVolumeTotalKey = 'volume:total';

export function sumHostVolumes(volumes: readonly { totalBytes: number; usedBytes: number }[]) {
  let totalBytes = 0;
  let usedBytes = 0;
  for (const volume of volumes) {
    totalBytes += volume.totalBytes;
    usedBytes += volume.usedBytes;
  }
  return totalBytes > 0 && Number.isSafeInteger(totalBytes) ? { totalBytes, usedBytes } : undefined;
}
