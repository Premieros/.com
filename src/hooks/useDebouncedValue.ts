import { useEffect, useState } from 'react';

/**
 * Debounce normal typing but allow a consumer to commit its current value
 * immediately. The committed value cancels any pending duplicate update.
 */
export function useFlushableDebouncedValue<T>(value: T, delayMs = 250) {
  const [debounced, setDebounced] = useState<T>(() => value);

  useEffect(() => {
    if (Object.is(value, debounced)) return;
    const handle = setTimeout(() => setDebounced(() => value), delayMs);
    return () => clearTimeout(handle);
  }, [value, debounced, delayMs]);

  return [debounced, setDebounced] as const;
}

/** Search scope, authorization and server filtering stay with each page. */
export function useDebouncedValue<T>(value: T, delayMs = 250): T {
  return useFlushableDebouncedValue(value, delayMs)[0];
}
