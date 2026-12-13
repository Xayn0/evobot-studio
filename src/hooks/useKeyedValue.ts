import { useState } from 'react';

/**
 * Returns `value`, but keeps returning the first value seen for a given `key` until the key
 * changes. Parents often pass freshly created but equivalent objects (e.g. a config copied out of
 * every training snapshot); keying them on their meaningful fields keeps memos and effects that
 * depend on them from re-running for nothing.
 *
 * Uses React's "adjust state while rendering" pattern, so the new value is visible in the same
 * render in which the key changes.
 */
export function useKeyedValue<T>(value: T, key: string): T {
  const [entry, setEntry] = useState({ key, value });
  if (entry.key !== key) {
    setEntry({ key, value });
    return value;
  }
  return entry.value;
}
