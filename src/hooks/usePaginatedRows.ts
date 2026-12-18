import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { supabase } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { isAuthSessionError } from '@/lib/authSessionError';
import { userFacingErrorMessage } from '@/lib/userFacingError';
import { createdAtIdCursor } from './createdAtIdCursor';

// Unified, reusable paginated-rows hook (audit M7). Every list/table page that
// previously issued an unbounded `.select('*')` (or a silent `.limit(N)`)
// should use this hook so list requests remain bounded and
// the user can explicitly load more. Search, when configured, is executed on
// the server so pagination/counts always refer to the complete matching set.
export interface PaginatedQueryOptions {
  /** Table name, e.g. 'sales'. */
  table: string;
  /** Column list for the data query (supports relations). Default '*' */
  select?: string;
  /** Server-side ordering applied to the data query. */
  order?: { column: string; ascending?: boolean };
  /** Opt-in keyset pagination for immutable non-null created_at and UUID id, descending. */
  createdAtIdKeyset?: boolean;
  /** Equality filter on branch_id (skipped when null/undefined). */
  branch_id?: string | null;
  /** Multi-branch filter. When provided, it takes precedence over branch_id. */
  branch_ids?: string[] | null;
  /** Optional PostgREST OR expression for trusted page-defined compound scopes. */
  or?: string;
  /** Additional equality filters: [{ column: 'status', value: 'open' }]. */
  filters?: { column: string; value: unknown }[];
  /** Optional server-side text search over one or more plain columns. */
  search?: { term: string; columns: string[]; relations?: Record<string, string[]> };
  /** Values excluded from a column, scoped by the same branch and pagination. */
  exclude?: { column: string; values: string[] };
  /** Exclusive upper bound for a timestamp or other ordered column. */
  maxExclusive?: { column: string; value: string };
  /** Optional lower-bound filter, used by centralized historical-data access. */
  min?: { column: string; value: string };
  /** Rows exposed per page. The hook fetches one extra row to detect hasMore. Default 50. */
  pageSize?: number;
  /** Cap the HTTP response at pageSize. A full last page is confirmed by one subsequent request. */
  strictPageSize?: boolean;
  /** Opt-in freshness window for low-volatility lists only. Explicit refresh always reads the server. */
  freshForMs?: number;
  /** Set to false to keep the hook idle (e.g. no branch selected yet). Default true. */
  enabled?: boolean;
}

export interface UsePaginatedRowsResult<T> {
  rows: T[];
  /** Direct setter so pages can keep optimistic local updates after CRUD. */
  setRows: Dispatch<SetStateAction<T[]>>;
  loading: boolean;
  loadingMore: boolean;
  error: string | null;
  total: number | null;
  hasMore: boolean;
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
  /** Fetch every matching server row independently of what the user has loaded. Intended for exports. */
  fetchAll: () => Promise<T[]>;
}

type FilterBuilder = ReturnType<ReturnType<typeof supabase.from>['select']>;

interface SessionCacheEntry<T> {
  rows: T[];
  total: number | null;
  hasMore: boolean;
  updatedAt: number;
}


// RAM-only cache. Nothing here is written to localStorage/IndexedDB. The query
// key includes the authenticated user and every business scope/filter so cached
// rows can never be reused across users, branches, searches, or history ranges.
const SESSION_CACHE_LIMIT = 80;
const SESSION_CACHE_MAX_AGE_MS = 5 * 60_000;
const sessionRowsCache = new Map<string, SessionCacheEntry<unknown>>();

function readSessionCache<T>(key: string): SessionCacheEntry<T> | undefined {
  const entry = sessionRowsCache.get(key);
  if (entry && Date.now() - entry.updatedAt >= SESSION_CACHE_MAX_AGE_MS) {
    sessionRowsCache.delete(key);
    return undefined;
  }
  return entry as SessionCacheEntry<T> | undefined;
}

function writeSessionCache<T>(key: string, entry: Omit<SessionCacheEntry<T>, 'updatedAt'>): void {
  const now = Date.now();
  for (const [cachedKey, cached] of sessionRowsCache) {
    if (now - cached.updatedAt >= SESSION_CACHE_MAX_AGE_MS) sessionRowsCache.delete(cachedKey);
  }
  if (sessionRowsCache.has(key)) sessionRowsCache.delete(key);
  sessionRowsCache.set(key, { ...entry, updatedAt: now } as SessionCacheEntry<unknown>);
  while (sessionRowsCache.size > SESSION_CACHE_LIMIT) {
    const oldest = sessionRowsCache.keys().next().value as string | undefined;
    if (!oldest) break;
    sessionRowsCache.delete(oldest);
  }
}

export function clearPaginatedRowsSessionCache(): void {
  sessionRowsCache.clear();
}

function safeSearchTerm(value: string): string {
  // `.or()` uses PostgREST filter syntax, so remove syntax separators while
  // keeping ordinary user text, spaces, Arabic, digits, barcode and SKU data.
  return value.trim().replace(/[(),]/g, ' ').replace(/\s+/g, ' ');
}

export function usePaginatedRows<T>(opts: PaginatedQueryOptions): UsePaginatedRowsResult<T> {
  const { user } = useAuth();
  const { table, select = '*', order, createdAtIdKeyset = false, branch_id, branch_ids, or, filters, exclude, maxExclusive, search, min, pageSize = 50, strictPageSize = false, freshForMs = 0, enabled = true } = opts;
  const branchIdsKey = JSON.stringify([...(branch_ids || [])].sort());
  const filterKey = JSON.stringify(filters ?? []);
  const excludeKey = JSON.stringify(exclude ?? null);
  const searchKey = JSON.stringify({ term: search?.term ?? '', columns: search?.columns ?? [], relations: search?.relations ?? {} });
  const hasSearch = Boolean(safeSearchTerm(search?.term ?? '') && search?.columns.length);
  const orderKey = order?.column ?? '';
  const orderAsc = order?.ascending !== false;
  const userId = user?.id ?? 'anonymous';

  const queryKey = useMemo(
    () => JSON.stringify({
      userId,
      table,
      select,
      orderKey,
      orderAsc,
      createdAtIdKeyset,
      branch_id: branch_id ?? null,
      branch_ids: branchIdsKey,
      or: or ?? null,
      filterKey,
      excludeKey,
      maxColumn: maxExclusive?.column ?? null,
      maxValue: maxExclusive?.value ?? null,
      searchKey,
      minColumn: min?.column ?? null,
      minValue: min?.value ?? null,
      pageSize,
      strictPageSize,
    }),
    [userId, table, select, orderKey, orderAsc, createdAtIdKeyset, branch_id, branchIdsKey, or, filterKey, excludeKey, maxExclusive?.column, maxExclusive?.value, searchKey, min?.column, min?.value, pageSize, strictPageSize],
  );

  const initialCache = enabled ? readSessionCache<T>(queryKey) : undefined;
  const [rows, setRowsState] = useState<T[]>(() => initialCache?.rows ?? []);
  const [loading, setLoading] = useState(() => enabled && !initialCache);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [total, setTotal] = useState<number | null>(() => initialCache?.total ?? null);
  const [hasMore, setHasMore] = useState(() => initialCache?.hasMore ?? false);
  const gen = useRef(0);
  const scope = useRef({ queryKey, enabled });
  const paginationRequest = useRef<number | null>(null);
  const refreshRequest = useRef<number | null>(null);
  const searchRequest = useRef<AbortController | null>(null);

  const setRows = useCallback<Dispatch<SetStateAction<T[]>>>((update) => {
    if (scope.current.queryKey !== queryKey || !scope.current.enabled) return;
    const activeScope = scope.current;
    setRowsState((previous) => {
      if (scope.current !== activeScope) return previous;
      const next = typeof update === 'function'
        ? (update as (rows: T[]) => T[])(previous)
        : update;
      const cached = readSessionCache<T>(queryKey);
      writeSessionCache<T>(queryKey, {
        rows: next,
        total: cached?.total ?? total,
        hasMore: cached?.hasMore ?? hasMore,
      });
      return next;
    });
  }, [queryKey, total, hasMore]);

  const applyFilters = useCallback(
    (q: FilterBuilder): FilterBuilder => {
      let bq = q;
      const scopedBranchIds = (branch_ids || []).filter(Boolean);
      if (scopedBranchIds.length > 0) bq = bq.in('branch_id', scopedBranchIds);
      else if (branch_id) bq = bq.eq('branch_id', branch_id);
      if (or) bq = bq.or(or);
      for (const f of filters ?? []) bq = bq.eq(f.column, f.value);
      if (exclude?.column && exclude.values.length) bq = bq.not(exclude.column, 'in', `(${exclude.values.join(',')})`);
      if (maxExclusive?.column && maxExclusive.value) bq = bq.lt(maxExclusive.column, maxExclusive.value);
      if (min?.column && min.value) bq = bq.gte(min.column, min.value);
      const term = safeSearchTerm(search?.term ?? '');
      const columns = (search?.columns ?? []).filter((column) => /^[a-zA-Z0-9_]+$/.test(column));
      if (term && columns.length > 0) {
        const clauses = columns.map((column) => `${column}.ilike.*${term}*`);
        for (const [relation, fields] of Object.entries(search?.relations ?? {})) {
          bq = bq.or(fields.map((field) => `${field}.ilike.*${term}*`).join(','), { referencedTable: relation });
          clauses.push(`${relation}.not.is.null`);
        }
        const filter = clauses.join(',');
        bq = bq.or(filter);
      }
      return bq;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by stable serialized option values
    [branch_id, branchIdsKey, or, filterKey, excludeKey, maxExclusive?.column, maxExclusive?.value, searchKey, min?.column, min?.value]
  );

  const buildDataQuery = useCallback(
    (from: number, to: number, after?: T): FilterBuilder => {
      // `table` and `select` are intentionally dynamic in this generic hook.
      // Narrow the Supabase overload to the filter-builder shape once here so
      // TypeScript does not recursively instantiate schema-string error types.
      const source = supabase.from(table) as unknown as {
        select: (columns: string) => FilterBuilder;
      };
      let q = applyFilters(source.select(select));
      if (createdAtIdKeyset) {
        q = q.order('created_at', { ascending: false }).order('id', { ascending: false });
        if (after !== undefined) q = q.or(createdAtIdCursor(after));
      } else if (order) q = q.order(order.column, { ascending: orderAsc });
      return q.range(from, to);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed by stable orderKey/orderAsc; `order` identity changes each render
    [table, select, applyFilters, orderKey, orderAsc, createdAtIdKeyset]
  );

  // Synchronize display scope before paint. This prevents a branch/filter change
  // from flashing rows belonging to the previous scope while the server request starts.
  useLayoutEffect(() => {
    scope.current = { queryKey, enabled };
    gen.current += 1;
    paginationRequest.current = null;
    refreshRequest.current = null;
    searchRequest.current?.abort();
    searchRequest.current = null;
    setError(null);
    setLoadingMore(false);

    if (!enabled) {
      setRowsState([]);
      setTotal(0);
      setHasMore(false);
      setLoading(false);
      return;
    }

    const cached = readSessionCache<T>(queryKey);
    if (cached) {
      setRowsState(cached.rows);
      setTotal(cached.total);
      setHasMore(cached.hasMore);
      setLoading(false);
    } else {
      setRowsState([]);
      setTotal(null);
      setHasMore(false);
      setLoading(true);
    }
  }, [queryKey, enabled]);

  const pageLastOffset = strictPageSize ? pageSize - 1 : pageSize;
  const refresh = useCallback(async () => {
    if (!enabled || scope.current.queryKey !== queryKey || !scope.current.enabled) return;

    paginationRequest.current = null;
    setLoadingMore(false);
    const g = ++gen.current;
    refreshRequest.current = g;
    searchRequest.current?.abort();
    const controller = hasSearch ? new AbortController() : null;
    searchRequest.current = controller;
    const cached = readSessionCache<T>(queryKey);
    // Stale-while-revalidate: keep already known rows visible and refresh quietly.
    setLoading(!cached);
    setError(null);

    try {
      // Identical concurrent PostgREST GET requests are already coalesced by
      // createPostgrestDedupingFetch, which also avoids attaching post-mutation
      // reads to older in-flight responses. Keep this hook focused on display SWR.
      const query = buildDataQuery(0, pageLastOffset);
      const { data, error: err, status } = await (controller ? query.abortSignal(controller.signal) : query);
      if (g !== gen.current) return;
      if (err) {
        setError(userFacingErrorMessage(err));
        // If there is no safe session snapshot, fail empty. If there is one,
        // preserve it and surface the refresh error without blocking the user.
        const denied = status === 401 || status === 403 || err.code === '42501' || isAuthSessionError(err);
        if (denied) sessionRowsCache.delete(queryKey);
        if (denied || !cached) {
          setRowsState([]);
          setTotal(0);
          setHasMore(false);
        }
        return;
      }

      const fetched = (data as T[]) || [];
      const page = fetched.slice(0, pageSize);
      const more = strictPageSize ? fetched.length === pageSize : fetched.length > pageSize;
      const nextTotal = more ? null : page.length;
      setRowsState(page);
      setHasMore(more);
      setTotal(nextTotal);
      writeSessionCache<T>(queryKey, { rows: page, hasMore: more, total: nextTotal });
    } catch (failure) {
      if (g === gen.current) setError(userFacingErrorMessage(failure));
    } finally {
      if (g === gen.current) {
        refreshRequest.current = null;
        searchRequest.current = null;
        setLoading(false);
      }
    }
  }, [buildDataQuery, enabled, hasSearch, pageLastOffset, pageSize, strictPageSize, queryKey]);

  const loadMore = useCallback(async () => {
    if (!enabled || loading || !hasMore || refreshRequest.current !== null || paginationRequest.current !== null
      || scope.current.queryKey !== queryKey || !scope.current.enabled) return;
    const g = gen.current;
    paginationRequest.current = g;
    setLoadingMore(true);
    setError(null);
    try {
      const { data, error: err } = createdAtIdKeyset
        ? await buildDataQuery(0, pageLastOffset, rows[rows.length - 1])
        : await buildDataQuery(rows.length, rows.length + pageLastOffset);
      if (g !== gen.current) return;
      if (err) {
        setError(userFacingErrorMessage(err));
        return;
      }
      const fetched = (data as T[]) || [];
      const page = fetched.slice(0, pageSize);
      const more = strictPageSize ? fetched.length === pageSize : fetched.length > pageSize;
      setRowsState((prev) => {
        if (g !== gen.current) return prev;
        const next = [...prev, ...page];
        const nextTotal = more ? null : next.length;
        writeSessionCache<T>(queryKey, { rows: next, hasMore: more, total: nextTotal });
        return next;
      });
      setHasMore(more);
      if (!more) setTotal(rows.length + page.length);
      else setTotal(null);
    } catch (failure) {
      if (g === gen.current) setError(userFacingErrorMessage(failure));
    } finally {
      if (g === gen.current) {
        paginationRequest.current = null;
        setLoadingMore(false);
      }
    }
  }, [buildDataQuery, enabled, pageLastOffset, pageSize, strictPageSize, queryKey, rows, loading, hasMore, createdAtIdKeyset]);

  const fetchAll = useCallback(async (): Promise<T[]> => {
    if (!enabled) return [];
    const activeScope = scope.current;
    const checkScope = () => {
      if (scope.current !== activeScope || activeScope.queryKey !== queryKey || !activeScope.enabled) {
        throw new Error('PAGINATED_SCOPE_CHANGED');
      }
    };
    checkScope();
    // Export/read-all is intentionally database-first and NEVER reads from the
    // session display cache. Every matching server row is fetched in batches.
    const batchSize = Math.max(pageSize, 1000);
    const all: T[] = [];
    let offset = 0;
    while (true) {
      const { data, error: err } = createdAtIdKeyset
        ? await buildDataQuery(0, batchSize - 1, all[all.length - 1])
        : await buildDataQuery(offset, offset + batchSize - 1);
      checkScope();
      if (err) throw err;
      const batch = (data as T[]) || [];
      all.push(...batch);
      if (batch.length < batchSize) break;
      offset += batch.length;
    }
    return all;
  }, [buildDataQuery, enabled, pageSize, queryKey, createdAtIdKeyset]);

  useLayoutEffect(() => () => {
    scope.current = { queryKey: '', enabled: false };
    gen.current += 1;
    paginationRequest.current = null;
    searchRequest.current?.abort();
    searchRequest.current = null;
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const cached = userId !== 'anonymous' && freshForMs > 0 ? readSessionCache<T>(queryKey) : undefined;
    if (cached && Date.now() - cached.updatedAt < Math.min(freshForMs, 30_000)) return;
    void refresh();
  }, [refresh, enabled, queryKey, userId, freshForMs]);

  return { rows, setRows, loading, loadingMore, error, total, hasMore, loadMore, refresh, fetchAll };
}
