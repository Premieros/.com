import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { fetchActiveOrders, EMPTY_POS_REALTIME } from '../services/posOrders';
import { posRealtimeEventMatchesWatchedOrders, subscribePosRealtime } from '../services/posRealtime';
import { mergeItemTransferSnapshot } from '../utils/itemTransfer';
import type { PosItemTransferSnapshot, PosRealtimeData } from '../types';

const SNAPSHOT_REFRESH_MIN_INTERVAL_MS = 2_000;

export interface UsePosRealtimeResult {
  data: PosRealtimeData;
  loading: boolean;
  error: string;
  applyTransferSnapshot: (snapshot: PosItemTransferSnapshot) => void;
  refresh: () => Promise<void>;
}

type Scope = { branchId: string };
const emptyState = (scope: Scope) => ({ scope, data: EMPTY_POS_REALTIME, loading: !!scope.branchId, error: '' });

export function usePosRealtime(branchId: string): UsePosRealtimeResult {
  const scope = useMemo<Scope>(() => ({ branchId }), [branchId]);
  const [state, setState] = useState(() => emptyState(scope));
  const activeScopeRef = useRef<Scope | null>(null);
  const generationRef = useRef(0);
  const inFlightRef = useRef(false);
  const trailingRefreshRef = useRef(false);
  const loadCyclePromiseRef = useRef<Promise<void> | null>(null);
  const watchedOrderIdsRef = useRef<Set<string>>(new Set());
  const visibleItemIdsRef = useRef<Set<string>>(new Set());
  const mutationRevisionRef = useRef(0);
  const eventRefreshTimerRef = useRef<number | null>(null);
  const lastReadStartedAtRef = useRef(0);
  const mountedRef = useRef(false);
  const refreshOnVisibleRef = useRef(false);

  const isCurrent = useCallback((requestedScope: Scope, generation: number) =>
    mountedRef.current && activeScopeRef.current === requestedScope && generationRef.current === generation, []);

  const load = useCallback((requestedScope: Scope, generation: number): Promise<void> => {
    if (!requestedScope.branchId || !isCurrent(requestedScope, generation)) return Promise.resolve();
    if (typeof document !== 'undefined' && document.hidden) {
      refreshOnVisibleRef.current = true;
      return Promise.resolve();
    }

    // Coalesce notifications only within the active scope generation. A
    // retired unresolved read must not delay the newly selected table list.
    if (inFlightRef.current && loadCyclePromiseRef.current) {
      trailingRefreshRef.current = true;
      return loadCyclePromiseRef.current;
    }

    inFlightRef.current = true;
    trailingRefreshRef.current = false;
    lastReadStartedAtRef.current = Date.now();
    const revision = mutationRevisionRef.current;
    const cycle = (async () => {
      try {
        const snapshot = await fetchActiveOrders(requestedScope.branchId, tables => {
          if (isCurrent(requestedScope, generation) && revision === mutationRevisionRef.current) {
            setState(current => current.scope === requestedScope && isCurrent(requestedScope, generation) && revision === mutationRevisionRef.current
              ? { ...current, data: { ...current.data, tables } } : current);
          }
        });
        if (isCurrent(requestedScope, generation) && revision === mutationRevisionRef.current) {
          watchedOrderIdsRef.current = new Set(snapshot.watchedOrderIds);
          visibleItemIdsRef.current = new Set(snapshot.orderItems.map((item) => item.id));
          setState(current => current.scope === requestedScope && isCurrent(requestedScope, generation) && revision === mutationRevisionRef.current
            ? { ...current, data: snapshot, loading: false, error: '' } : current);
        }
      } catch (err) {
        if (isCurrent(requestedScope, generation) && revision === mutationRevisionRef.current) {
          setState(current => current.scope === requestedScope && isCurrent(requestedScope, generation) && revision === mutationRevisionRef.current
            ? { ...current, loading: false, error: err instanceof Error ? err.message : String(err) } : current);
        }
      } finally {
        // A retired read must never release the replacement read's lock or
        // timer, even when its branch identifier happens to match again.
        if (isCurrent(requestedScope, generation)) {
          inFlightRef.current = false;
          if (revision !== mutationRevisionRef.current) trailingRefreshRef.current = true;
          if (trailingRefreshRef.current) {
            if (document.hidden) refreshOnVisibleRef.current = true;
            else if (eventRefreshTimerRef.current === null) {
              eventRefreshTimerRef.current = window.setTimeout(() => {
                if (!isCurrent(requestedScope, generation)) return;
                eventRefreshTimerRef.current = null;
                void load(requestedScope, generation);
              }, Math.max(150, SNAPSHOT_REFRESH_MIN_INTERVAL_MS - (Date.now() - lastReadStartedAtRef.current)));
            }
          }
        }
      }
    })();

    loadCyclePromiseRef.current = cycle;
    void cycle.finally(() => {
      if (loadCyclePromiseRef.current === cycle) loadCyclePromiseRef.current = null;
    });
    return cycle;
  }, [isCurrent]);

  useLayoutEffect(() => {
    mountedRef.current = true;
    activeScopeRef.current = scope;
    const generation = ++generationRef.current;
    trailingRefreshRef.current = false;
    inFlightRef.current = false;
    loadCyclePromiseRef.current = null;
    refreshOnVisibleRef.current = false;
    lastReadStartedAtRef.current = 0;
    watchedOrderIdsRef.current = new Set();
    visibleItemIdsRef.current = new Set();
    setState(emptyState(scope));
    let unsubscribe: (() => void) | undefined;

    if (scope.branchId) {
      void load(scope, generation);
      const scheduleRefresh = () => {
        if (!isCurrent(scope, generation)) return;
        if (document.hidden) {
          refreshOnVisibleRef.current = true;
          return;
        }
        if (eventRefreshTimerRef.current !== null) return;
        eventRefreshTimerRef.current = window.setTimeout(() => {
          if (!isCurrent(scope, generation)) return;
          eventRefreshTimerRef.current = null;
          void load(scope, generation);
        }, Math.max(150, SNAPSHOT_REFRESH_MIN_INTERVAL_MS - (Date.now() - lastReadStartedAtRef.current)));
      };
      unsubscribe = subscribePosRealtime({
        branchId: scope.branchId,
        onEvent: scheduleRefresh,
        shouldRefresh: (event) => isCurrent(scope, generation) &&
          posRealtimeEventMatchesWatchedOrders(event, watchedOrderIdsRef.current, visibleItemIdsRef.current),
      });
    }
    // Realtime does not replay hidden-tab notifications. Resume one scoped
    // snapshot when becoming visible, without introducing polling.
    const onVisibility = () => {
      if (!isCurrent(scope, generation) || !scope.branchId) return;
      if (document.hidden) {
        refreshOnVisibleRef.current = true;
      } else if (refreshOnVisibleRef.current) {
        refreshOnVisibleRef.current = false;
        if (eventRefreshTimerRef.current !== null) {
          window.clearTimeout(eventRefreshTimerRef.current);
          eventRefreshTimerRef.current = null;
        }
        void load(scope, generation);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      mountedRef.current = false;
      activeScopeRef.current = null;
      generationRef.current += 1;
      trailingRefreshRef.current = false;
      if (eventRefreshTimerRef.current !== null) {
        window.clearTimeout(eventRefreshTimerRef.current);
        eventRefreshTimerRef.current = null;
      }
      unsubscribe?.();
    };
  }, [scope, load, isCurrent]);

  const applyTransferSnapshot = useCallback((snapshot: PosItemTransferSnapshot) => {
    const generation = generationRef.current;
    if (!isCurrent(scope, generation) || !scope.branchId || !snapshot.orders.length || snapshot.orders.some((order) => order.branch_id !== scope.branchId)) return;
    mutationRevisionRef.current += 1;
    setState(current => {
      if (current.scope !== scope || !isCurrent(scope, generation)) return current;
      const next = mergeItemTransferSnapshot(current.data, snapshot, scope.branchId);
      watchedOrderIdsRef.current = new Set(next.watchedOrderIds);
      visibleItemIdsRef.current = new Set(next.orderItems.map((item) => item.id));
      return { ...current, data: next };
    });
  }, [scope, isCurrent]);

  // A refresh callback retained by a previous branch's async operation must
  // not start a read for the newly selected branch.
  const refresh = useCallback(() => load(scope, generationRef.current), [load, scope]);

  // Never publish stale branch data (or its error/loading flag) during the
  // render before the committed branch-change effect.
  const visible = state.scope === scope ? state : emptyState(scope);
  return { data: visible.data, loading: visible.loading, error: visible.error, applyTransferSnapshot, refresh };
}
