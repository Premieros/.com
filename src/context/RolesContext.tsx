import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import { AuthRepository } from '@/core/repositories/AuthRepository';
import {
  ALL_PERMISSIONS,
  ROLE_META,
  type Permission,
  type RoleDef,
} from '../lib/permissionDefs';

export type RoleScope = 'global' | 'branch';

export interface RoleDefRow extends Omit<RoleDef, 'role'> {
  role: string;
  scope: RoleScope;
  branch_id: string | null;
  description_ar: string | null;
  description_en: string | null;
  is_active: boolean;
}

interface RolesContextValue {
  rolesList: RoleDefRow[];
  rolePermissionsMap: Record<string, Permission[]>;
  roleMeta: Record<string, { ar: string; en: string }>;
  loading: boolean;
  catalogAvailable: boolean;
  refresh: () => Promise<void>;
  saveRole: (role: string, permissions: Permission[]) => Promise<boolean>;
  createRole: (input: {
    role: string;
    name_ar: string;
    name_en?: string;
    permissions: Permission[];
    scope?: RoleScope;
    branch_id?: string | null;
    description_ar?: string | null;
    description_en?: string | null;
  }) => Promise<{ success: boolean; error?: string; role?: string }>;
  deleteRole: (role: string) => Promise<{ success: boolean; error?: string }>;
}

const RolesContext = createContext<RolesContextValue | undefined>(undefined);
const ROLE_REFRESH_INTERVAL_MS = 5 * 60_000;

export function RolesProvider({ children }: { children: ReactNode }) {
  const { session, user } = useAuth();
  const sessionUserId = session?.user?.id ?? null;
  const actorId = sessionUserId && user?.id === sessionUserId && user.is_active !== false ? sessionUserId : null;
  const roleCode = actorId ? user?.role ?? null : null;
  const primaryBranchId = actorId ? user?.branch_id ?? null : null;
  const scopeKey = actorId && roleCode ? JSON.stringify([actorId, roleCode, primaryBranchId]) : null;
  const [snapshot, setSnapshot] = useState<{ scopeKey: string; generation: number; rows: RoleDefRow[]; full: boolean; catalogAvailable: boolean } | null>(null);
  const currentScope = useRef<string | null>(null);
  const currentActor = useRef<string | null>(null);
  const requestVersion = useRef(0);
  const scopeGeneration = useRef(0);
  useLayoutEffect(() => {
    const prior = currentActor.current;
    if (prior && prior !== actorId && prior !== sessionUserId) AuthRepository.clearRolesMatrix(prior);
    currentActor.current = actorId;
    currentScope.current = scopeKey;
    requestVersion.current += 1;
    scopeGeneration.current += 1;
    setSnapshot(previous => previous?.scopeKey === scopeKey ? previous : null);
    return () => { currentScope.current = null; requestVersion.current += 1; scopeGeneration.current += 1; };
  }, [actorId, scopeKey, sessionUserId]);
  useEffect(() => { AuthRepository.clearRolesMatrix(); }, []);

  const current = snapshot?.scopeKey === scopeKey ? snapshot : null;
  const visibleRows = useMemo(() => current?.rows ?? [], [current]);
  const rolesList = useMemo(() => current?.full ? visibleRows : [], [current, visibleRows]);
  const loading = !!sessionUserId && (!scopeKey || !current);
  const catalogAvailable = current?.catalogAvailable === true;
  const catalogGeneration = current?.generation;
  const liveCatalog = useRef(false);
  useLayoutEffect(() => {
    liveCatalog.current = catalogAvailable;
    return () => { liveCatalog.current = false; };
  }, [catalogAvailable, scopeKey]);

  const refresh = useCallback(async () => {
    if (!scopeKey || !actorId || !roleCode || currentScope.current !== scopeKey) return;
    const generation = scopeGeneration.current;
    const request = ++requestVersion.current;
    const isCurrent = () => currentScope.current === scopeKey && requestVersion.current === request;
    try {
      const { data, error } = await supabase.from('roles').select('*');
      if (!isCurrent()) return;
      if (!error && Array.isArray(data)) {
        const rows: RoleDefRow[] = (data as RoleDefRow[]).map(row => ({
          role: row.role, name_ar: row.name_ar, name_en: row.name_en,
          permissions: normalizePermissions(row.permissions), updated_at: row.updated_at,
          scope: row.scope, branch_id: row.branch_id ?? null,
          description_ar: row.description_ar ?? null, description_en: row.description_en ?? null,
          is_active: row.is_active === true,
        }));
        const own = rows.find(row => row.role === roleCode && row.is_active
          && (row.scope === 'global' || (row.scope === 'branch' && !!primaryBranchId && row.branch_id === primaryBranchId)));
        if (own) AuthRepository.saveRolesMatrix(actorId, roleCode, primaryBranchId, own);
        else AuthRepository.clearRolesMatrix(actorId);
        setSnapshot({ scopeKey, generation, rows, full: true, catalogAvailable: true });
        return;
      }
    } catch { /* network failure uses only this actor's verified snapshot */ }
    if (!isCurrent()) return;
    const cached = AuthRepository.getCachedRolesMatrix(actorId, roleCode, primaryBranchId);
    setSnapshot(previous => previous?.scopeKey === scopeKey
      ? { ...previous, catalogAvailable: false }
      : { scopeKey, generation, rows: cached ? [{ ...cached, permissions: normalizePermissions(cached.permissions) }] : [], full: false, catalogAvailable: false });
  }, [scopeKey, actorId, roleCode, primaryBranchId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!sessionUserId) return;

    let lastRefreshAt = Date.now();
    const refreshNow = () => {
      lastRefreshAt = Date.now();
      void refresh();
    };
    const refreshIfStale = () => {
      if (Date.now() - lastRefreshAt < 60_000) return;
      refreshNow();
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') refreshIfStale();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshNow();
    }, ROLE_REFRESH_INTERVAL_MS);

    window.addEventListener('focus', refreshIfStale);
    window.addEventListener('online', refreshIfStale);
    document.addEventListener('visibilitychange', refreshWhenVisible);

    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', refreshIfStale);
      window.removeEventListener('online', refreshIfStale);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [sessionUserId, refresh]);

  const rolePermissionsMap = useMemo(() => {
    const map: Record<string, Permission[]> = {};
    for (const def of visibleRows) {
      if (!def.is_active) continue;
      if (def.role === roleCode && !(def.scope === 'global' || (def.scope === 'branch' && !!primaryBranchId && def.branch_id === primaryBranchId))) continue;
      map[def.role] = def.permissions;
    }
    return map;
  }, [visibleRows, roleCode, primaryBranchId]);

  const roleMeta = useMemo(() => {
    const meta: Record<string, { ar: string; en: string }> = { ...ROLE_META };
    for (const def of visibleRows) {
      if (!meta[def.role]) {
        meta[def.role] = { ar: def.name_ar || def.role, en: def.name_en || def.role };
      } else {
        meta[def.role] = { ar: def.name_ar || meta[def.role].ar, en: def.name_en || meta[def.role].en };
      }
    }
    return meta;
  }, [visibleRows]);

  const saveRole = useCallback(async (role: string, permissions: Permission[]): Promise<boolean> => {
    const generation = catalogGeneration;
    const existing = rolesList.find((r) => r.role === role);
    // Editing a role must never implicitly create one or report a successful
    // save when RLS matched zero rows. Creation has its own explicit action.
    if (!existing || !scopeKey || !catalogAvailable || !liveCatalog.current || currentScope.current !== scopeKey || scopeGeneration.current !== generation) return false;
    try {
      const { data, error } = await supabase.from('roles')
        .update({ permissions, updated_at: new Date().toISOString() })
        .eq('role', role)
        .select('role,permissions');
      if (currentScope.current !== scopeKey || scopeGeneration.current !== generation) return false;
      const row = Array.isArray(data) && data.length === 1 ? data[0] : null;
      const expected = [...permissions].sort();
      const confirmed = Array.isArray(row?.permissions)
        ? [...row.permissions].sort()
        : null;
      const saved = !error && row?.role === role && confirmed !== null
        && confirmed.length === expected.length
        && expected.every((permission, index) => permission === confirmed[index]);
      // A read-only refresh reconciles the visible persisted state even for
      // a rejected or unconfirmed write. Never retry the write automatically.
      if (currentScope.current !== scopeKey || scopeGeneration.current !== generation) return false;
      await refresh();
      return currentScope.current === scopeKey && scopeGeneration.current === generation && saved;
    } catch {
      // Transport failure can mean an unknown outcome. Keep the draft.
      try { if (currentScope.current === scopeKey && scopeGeneration.current === generation) await refresh(); } catch { /* no confirmed read */ }
      return false;
    }
  }, [rolesList, refresh, scopeKey, catalogAvailable, catalogGeneration]);

  const createRole = useCallback(async (input: {
    role: string;
    name_ar: string;
    name_en?: string;
    permissions: Permission[];
    scope?: RoleScope;
    branch_id?: string | null;
    description_ar?: string | null;
    description_en?: string | null;
  }): Promise<{ success: boolean; error?: string; role?: string }> => {
    const generation = catalogGeneration;
    if (!scopeKey || !catalogAvailable || !liveCatalog.current || currentScope.current !== scopeKey || scopeGeneration.current !== generation) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    const role = input.role.trim().replace(/\s+/g, '_').toLowerCase();
    if (!role) return { success: false, error: 'ROLE_CODE_REQUIRED' };
    if (rolesList.some((r) => r.role === role)) return { success: false, error: 'ROLE_EXISTS' };
    const { error } = await supabase.from('roles').insert({
      role,
      name_ar: input.name_ar.trim(),
      name_en: input.name_en?.trim() || input.name_ar.trim(),
      permissions: input.permissions,
      scope: input.scope ?? 'global',
      branch_id: input.branch_id ?? null,
      description_ar: input.description_ar?.trim() || null,
      description_en: input.description_en?.trim() || null,
      is_active: true,
      updated_at: new Date().toISOString(),
    });
    if (currentScope.current !== scopeKey || scopeGeneration.current !== generation) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    if (error) return { success: false, error: error.message };
    await refresh();
    if (currentScope.current !== scopeKey || scopeGeneration.current !== generation) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    return { success: true, role };
  }, [rolesList, refresh, scopeKey, catalogAvailable, catalogGeneration]);

  const deleteRole = useCallback(async (role: string): Promise<{ success: boolean; error?: string }> => {
    const generation = catalogGeneration;
    if (!scopeKey || !catalogAvailable || !liveCatalog.current || currentScope.current !== scopeKey || scopeGeneration.current !== generation) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    const def = rolesList.find((r) => r.role === role);
    if (!def) return { success: false, error: 'NOT_FOUND' };
    if (def.scope === 'global' && Object.prototype.hasOwnProperty.call(ROLE_META, role)) {
      return { success: false, error: 'SYSTEM_ROLE' };
    }
    const { count, error: countError } = await supabase
      .from('users')
      .select('id', { count: 'exact', head: true })
      .eq('role', role);
    if (currentScope.current !== scopeKey || scopeGeneration.current !== generation) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    if (!liveCatalog.current) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    if (countError) return { success: false, error: countError.message };
    if ((count ?? 0) > 0) return { success: false, error: 'ROLE_IN_USE' };
    const { error } = await supabase.from('roles').delete().eq('role', role);
    if (currentScope.current !== scopeKey || scopeGeneration.current !== generation) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    if (error) return { success: false, error: error.message };
    await refresh();
    if (currentScope.current !== scopeKey || scopeGeneration.current !== generation) return { success: false, error: 'ROLE_CATALOG_UNAVAILABLE' };
    return { success: true };
  }, [rolesList, refresh, scopeKey, catalogAvailable, catalogGeneration]);

  return (
    <RolesContext.Provider value={{ rolesList, rolePermissionsMap, roleMeta, loading, catalogAvailable, refresh, saveRole, createRole, deleteRole }}>
      {children}
    </RolesContext.Provider>
  );
}

function normalizePermissions(value: unknown): Permission[] {
  if (!Array.isArray(value)) return [];
  const known = new Set<string>(ALL_PERMISSIONS);
  return value.filter((p): p is Permission => typeof p === 'string' && known.has(p));
}

export function useRoles() {
  const ctx = useContext(RolesContext);
  if (!ctx) throw new Error('useRoles must be used within RolesProvider');
  return ctx;
}
