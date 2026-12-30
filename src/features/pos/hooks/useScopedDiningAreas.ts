import { useCallback, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from 'react';
import { supabase } from '@/api';
import type { DiningArea } from '@/lib/types';

type AreaScope = { actorId: string; branchId: string };
type AreaReadOrder = 'name' | 'sort_order' | 'sort_then_name';
type AreaSnapshot = { scope: AreaScope; areas: DiningArea[]; loading: boolean; error: unknown };
const EMPTY_AREAS: DiningArea[] = [];

/** All floor reads and local projections belong to one authorized actor and active branch.
 * A fresh scope object also distinguishes A → B → A from an earlier request for A.
 */
export function useScopedDiningAreas(actorId: string | null | undefined, branchId: string) {
  const scope = useMemo<AreaScope | null>(() => actorId && branchId ? { actorId, branchId } : null, [actorId, branchId]);
  const live = useRef<AreaScope | null>(null);
  const sequence = useRef(0);
  const [snapshot, setSnapshot] = useState<AreaSnapshot | null>(null);

  useLayoutEffect(() => {
    live.current = scope;
    return () => { live.current = null; sequence.current++; };
  }, [scope]);

  const scoped = snapshot?.scope === scope ? snapshot : null;
  const areas = scoped?.areas ?? EMPTY_AREAS;
  const loading = !!scope && (scoped?.loading ?? true);
  const error = scoped?.error ?? null;

  const setAreas = useCallback((next: SetStateAction<DiningArea[]>) => {
    if (!scope || live.current !== scope) return;
    setSnapshot(previous => {
      if (live.current !== scope) return previous;
      const prior = previous?.scope === scope ? previous : null;
      const rows = typeof next === 'function' ? next(prior?.areas ?? EMPTY_AREAS) : next;
      return { scope, areas: rows.filter(row => row.branch_id === scope.branchId), loading: prior?.loading ?? false, error: prior?.error ?? null };
    });
  }, [scope]);

  const refresh = useCallback(async (order: AreaReadOrder = 'name') => {
    if (!scope || live.current !== scope) return { data: EMPTY_AREAS, error: null };
    const read = ++sequence.current;
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const error = new Error('DINING_AREAS_OFFLINE');
      setSnapshot(previous => live.current === scope && sequence.current === read
        ? { scope, areas: EMPTY_AREAS, loading: false, error } : previous);
      return { data: EMPTY_AREAS, error };
    }
    const current = () => live.current === scope && sequence.current === read;
    setSnapshot(previous => current() ? { scope, areas: previous?.scope === scope ? previous.areas : EMPTY_AREAS, loading: true, error: null } : previous);
    try {
      let query = supabase.from('dining_areas').select('*').eq('branch_id', scope.branchId);
      query = query.order(order === 'name' ? 'name' : 'sort_order');
      if (order === 'sort_then_name') query = query.order('name');
      const response = await query;
      const rows = ((response.data ?? []) as DiningArea[]).filter(row => row.branch_id === scope.branchId);
      if (current()) setSnapshot(previous => current()
        ? { scope, areas: response.error ? EMPTY_AREAS : rows, loading: false, error: response.error }
        : previous);
      return { data: response.error ? EMPTY_AREAS : rows, error: response.error };
    } catch (error) {
      if (current()) setSnapshot(previous => current() ? { scope, areas: EMPTY_AREAS, loading: false, error } : previous);
      return { data: EMPTY_AREAS, error };
    }
  }, [scope]);

  const isCurrentScope = useCallback(() => !!scope && live.current === scope, [scope]);
  return { areas, loading, error, refresh, setAreas, scope, isCurrentScope };
}
