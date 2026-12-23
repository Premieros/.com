import { useCallback, useState } from 'react';
import { useFlushableDebouncedValue } from './useDebouncedValue';

/**
 * For admin lists that query the server. Typing waits for the same brief
 * pause across lists, while an explicit Enter commits immediately.
 * Callers own columns, filters, branch scope, paging and permissions.
 */
export function useServerListSearch() {
  const [search, setSearch] = useState('');
  const [searchTerm, setSearchTerm] = useFlushableDebouncedValue(search);
  const submitSearch = useCallback((value: string) => {
    setSearch(value);
    setSearchTerm(value);
  }, [setSearchTerm]);
  const clearSearch = useCallback(() => submitSearch(''), [submitSearch]);
  return { search, setSearch, searchTerm, submitSearch, clearSearch };
}
