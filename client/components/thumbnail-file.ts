import { useEffect, useRef, useState } from 'react';

export const thumbnailFileTypes = ['image/jpeg', 'image/png', 'image/webp'];

export function useThumbnailFile() {
  const [source, setSource] = useState<string>();
  const urlRef = useRef<string>(null);

  function release() {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    [],
  );

  function select(file: File): boolean {
    if (
      !thumbnailFileTypes.includes(file.type) ||
      !file.size ||
      file.size > 10 * 1024 * 1024
    )
      return false;
    release();
    urlRef.current = URL.createObjectURL(file);
    setSource(urlRef.current);
    return true;
  }

  function close() {
    release();
    setSource(undefined);
  }

  return { source, select, close };
}
