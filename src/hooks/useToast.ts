import { useCallback, useEffect, useRef, useState } from 'react';

const TOAST_MS = 3400;

/** A single non-blocking status message that disappears after a few seconds. */
export function useToast(): { toast: string | null; notify: (message: string) => void } {
  const [toast, setToast] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  const notify = useCallback((message: string) => {
    setToast(message);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      setToast(null);
      timerRef.current = null;
    }, TOAST_MS);
  }, []);

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  return { toast, notify };
}
