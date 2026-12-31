import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { pos } from '@/api';
import type { ActiveShiftInfo } from './usePosOrderBase';

type ShiftScope = { actorId: string; branchId: string; sessionIdentity: string | null };
type ShiftSnapshot = { scope: ShiftScope; status: 'loading' | 'open' | 'closed' | 'error'; shift: ActiveShiftInfo | null };

function readShift(value: unknown): { status: 'open' | 'closed'; shift: ActiveShiftInfo | null } | null {
  if (!value || typeof value !== 'object') return null;
  const result = value as Record<string, unknown>;
  if (result.success === false || result.error) return null;
  if (result.open === false) return { status: 'closed', shift: null };
  if (result.open !== true || !result.shift || typeof result.shift !== 'object') return null;
  const raw = result.shift as Record<string, unknown>;
  const number = (v: unknown) => typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
  const expected = number(raw.expected), opening = number(raw.opening_amount);
  if (typeof raw.id !== 'string' || !raw.id || typeof raw.opened_at !== 'string' || !raw.opened_at
    || !Number.isFinite(expected) || !Number.isFinite(opening)) return null;
  return { status: 'open', shift: { id: raw.id, expected, opened_at: raw.opened_at, opening_amount: opening } };
}

/** One verified read belongs to one actor, session and active branch.
 * A new scope object distinguishes A→B→A from an earlier read for A.
 * Only an explicit successful open:false is a confirmed closed shift. */
export function useScopedActiveShift(actorId: string | null | undefined, branchId: string, requiresShift: boolean, sessionIdentity: string | null = null) {
  const scope = useMemo<ShiftScope | null>(() => requiresShift && actorId && branchId
    ? { actorId, branchId, sessionIdentity } : null, [actorId, branchId, requiresShift, sessionIdentity]);
  const live = useRef<ShiftScope | null>(null);
  const sequence = useRef(0);
  const [snapshot, setSnapshot] = useState<ShiftSnapshot | null>(null);
  useLayoutEffect(() => {
    live.current = scope;
    return () => { live.current = null; sequence.current++; };
  }, [scope]);

  const refresh = useCallback(async () => {
    if (!scope || live.current !== scope) return;
    const read = ++sequence.current;
    const current = () => live.current === scope && sequence.current === read;
    const commit = (status: ShiftSnapshot['status'], shift: ActiveShiftInfo | null) =>
      setSnapshot(previous => current() ? { scope, status, shift } : previous);
    commit('loading', null);
    try {
      const { data, error } = await pos.getActiveShift({ p_branch_id: scope.branchId });
      const resolved = !error ? readShift(data) : null;
      if (!current()) return;
      if (resolved) commit(resolved.status, resolved.shift);
      else commit('error', null);
    } catch {
      if (current()) commit('error', null);
    }
  }, [scope]);
  useEffect(() => { void refresh(); }, [refresh]);

  const scoped = snapshot?.scope === scope ? snapshot : null;
  const activeShift = scoped?.status === 'open' ? scoped.shift : null;
  const shiftChecked = !requiresShift || !branchId || scoped?.status === 'open' || scoped?.status === 'closed';
  return { activeShift, shiftChecked, shiftStatusError: scoped?.status === 'error', refresh };
}

/** A visible close dialog requires a fresh deliberate action for this verified
 * scope. Losing verification closes it; even a same-shift retry never restores
 * a previous closing intent. Keep modal ownership mounted for automatic reports. */
export function useScopedShiftModalIntent(actorId: string | null | undefined, branchId: string, sessionIdentity: string | null, shiftId: string | undefined, allowed: boolean) {
  const target = useMemo(() => allowed && actorId && branchId && sessionIdentity && shiftId
    ? { actorId, branchId, sessionIdentity, shiftId } : null,
  [allowed, actorId, branchId, sessionIdentity, shiftId]);
  const [intent, setIntent] = useState<{ target: NonNullable<typeof target> } | null>(null);
  const open = () => { if (target) setIntent({ target }); };
  const close = () => setIntent(previous => previous === intent ? null : previous);
  return { isOpen: !!target && intent?.target === target, open, close };
}
