import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { supabase } from '@/api';
import { useAuth } from '@/context/AuthContext';
import type { Branch } from '@/lib/types';
import { userFacingErrorMessage } from '@/lib/userFacingError';

const BRANCHES_CHANGED_EVENT = 'premier:branches-changed';
const branchCacheByUser = new Map<string, Branch[]>();
const branchRequestByUser = new Map<string, Promise<Branch[]>>();

async function fetchBranchesForUser(userId: string, force = false): Promise<Branch[]> {
  const cached = branchCacheByUser.get(userId);
  if (!force && cached !== undefined) return cached;

  const existing = branchRequestByUser.get(userId);
  if (existing) return existing;

  const pending: Promise<Branch[]> = Promise.resolve().then(async () => {
    const { data, error } = await supabase.from('branches').select('*').order('name');
    // An invalidation may replace this request while it is in flight. Only
    // the current request can publish or write the offline copy.
    if (branchRequestByUser.get(userId) !== pending) {
      return branchRequestByUser.get(userId) ?? branchCacheByUser.get(userId) ?? [];
    }
    if (error) throw error;
    const next = (data as Branch[]) || [];
    branchCacheByUser.set(userId, next);
    try {
      if (typeof localStorage !== 'undefined') {
        const storageKey = `premier:cached_branches:${userId}`;
        if (next.length > 0) localStorage.setItem(storageKey, JSON.stringify(next));
        else localStorage.removeItem(storageKey);
      }
    } catch {
      // The branch directory is still usable in memory.
    }
    return next;
  }).finally(() => {
    if (branchRequestByUser.get(userId) === pending) branchRequestByUser.delete(userId);
  });

  branchRequestByUser.set(userId, pending);
  return pending;
}

export function notifyBranchesChanged(): void {
  branchCacheByUser.clear();
  branchRequestByUser.clear();
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(BRANCHES_CHANGED_EVENT));
  }
}

function getInitialBranches(userId: string | null): Branch[] {
  if (!userId) return [];
  const inMem = branchCacheByUser.get(userId);
  if (inMem !== undefined) return inMem;
  try {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem(`premier:cached_branches:${userId}`);
      if (saved) return JSON.parse(saved) as Branch[];
    }
  } catch {
    // ignore
  }
  return [];
}

export function useBranches() {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [result, setResult] = useState(() => {
    const branches = getInitialBranches(userId);
    return { userId, branches, loading: Boolean(userId) && branches.length === 0, error: null as string | null };
  });
  const currentUser = useRef(userId);
  useLayoutEffect(() => {
    currentUser.current = userId;
    return () => { currentUser.current = null; };
  }, [userId]);

  const refresh = useCallback(async () => {
    if (!userId || currentUser.current !== userId) return;
    setResult((previous) => previous.userId === userId
      ? { ...previous, loading: previous.branches.length === 0 }
      : { userId, branches: [], loading: true, error: null });
    try {
      const branches = await fetchBranchesForUser(userId, true);
      if (currentUser.current === userId) setResult({ userId, branches, loading: false, error: null });
    } catch (err) {
      if (currentUser.current !== userId) return;
      const branches = getInitialBranches(userId);
      setResult({ userId, branches, loading: false, error: branches.length ? null : userFacingErrorMessage(err) });
    }
  }, [userId]);

  useEffect(() => {
    const cached = userId ? branchCacheByUser.get(userId) : [];
    const branches = cached ?? getInitialBranches(userId);
    setResult({ userId, branches, loading: cached === undefined && branches.length === 0, error: null });
    if (cached === undefined) void refresh();

    window.addEventListener(BRANCHES_CHANGED_EVENT, refresh);
    return () => window.removeEventListener(BRANCHES_CHANGED_EVENT, refresh);
  }, [refresh, userId]);

  const visible: Pick<typeof result, 'branches' | 'loading' | 'error'> = result.userId === userId
    ? result
    : { branches: [], loading: Boolean(userId), error: null };
  return { branches: visible.branches, loading: visible.loading, error: visible.error, refresh };
}
