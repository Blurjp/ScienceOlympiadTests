'use client';

import { useCallback, useState } from 'react';
import { useSearchParams } from 'next/navigation';

/**
 * State mirrored in the page's query string, so that leaving the page and
 * coming back (or refreshing, or sharing the link) restores it. The current
 * history entry is replaced: Back still leaves the page, not the last filter.
 */
export function useUrlState<T extends string>(
  key: string,
  initial: T,
  isValid?: (value: string) => boolean
): [T, (next: T) => void] {
  const params = useSearchParams();
  const [value, setValue] = useState<T>(() => {
    const found = params?.get(key);
    return found && (!isValid || isValid(found)) ? (found as T) : initial;
  });

  const set = useCallback(
    (next: T) => {
      setValue(next);
      const url = new URL(window.location.href);
      if (next === initial) url.searchParams.delete(key);
      else url.searchParams.set(key, next);
      try {
        window.history.replaceState(window.history.state, '', url);
      } catch {
        // Browsers limit how often this may be called; the state still holds
      }
    },
    [key, initial]
  );

  return [value, set];
}
