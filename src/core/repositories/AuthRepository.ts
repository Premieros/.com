import type { AppUser } from '@/lib/types';
import type { RoleDefRow } from '@/context/RolesContext';

const USER_PROFILE_KEY = 'premier:cached_app_user_profile';
const ROLES_MATRIX_KEY = 'premier:cached_roles_matrix'; // legacy shared cache, never read
const roleCacheKey = (actorId: string) => `${ROLES_MATRIX_KEY}:${actorId}`;

export class AuthRepository {
  public static saveUserProfile(user: AppUser): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(USER_PROFILE_KEY, JSON.stringify(user));
      }
    } catch (e) {
      console.warn('[AuthRepository] Failed to save user profile cache', e);
    }
  }

  public static getCachedUserProfile(): AppUser | null {
    try {
      if (typeof localStorage !== 'undefined') {
        const str = localStorage.getItem(USER_PROFILE_KEY);
        return str ? (JSON.parse(str) as AppUser) : null;
      }
    } catch (e) {
      console.warn('[AuthRepository] Failed to read cached user profile', e);
    }
    return null;
  }

  public static clearUserProfile(): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(USER_PROFILE_KEY);
      }
    } catch {
      // ignore
    }
  }

  public static saveRolesMatrix(actorId: string, roleCode: string, primaryBranchId: string | null, role: RoleDefRow): void {
    try {
      if (typeof localStorage !== 'undefined' && role.role === roleCode && role.is_active
          && (role.scope === 'global' || role.branch_id === primaryBranchId)) {
        // Persist only the authenticated actor's own role, not the shared catalog.
        localStorage.setItem(roleCacheKey(actorId), JSON.stringify({
          version: 1, actorId, roleCode, primaryBranchId,
          role: { role: role.role, name_ar: role.name_ar, name_en: role.name_en,
            permissions: role.permissions, scope: role.scope, branch_id: role.branch_id,
            description_ar: null, description_en: null, is_active: true },
        }));
      }
    } catch (e) {
      console.warn('[AuthRepository] Failed to save roles matrix cache', e);
    }
  }

  public static getCachedRolesMatrix(actorId: string, roleCode: string, primaryBranchId: string | null): RoleDefRow | null {
    try {
      if (typeof localStorage === 'undefined') return null;
      const str = localStorage.getItem(roleCacheKey(actorId));
      if (!str) return null;
      const cached = JSON.parse(str);
      const role = cached?.role;
      if (cached?.version !== 1 || cached.actorId !== actorId || cached.roleCode !== roleCode
          || cached.primaryBranchId !== primaryBranchId || role?.role !== roleCode || role.is_active !== true
          || typeof role.name_ar !== 'string' || typeof role.name_en !== 'string'
          || !Array.isArray(role.permissions) || !role.permissions.every((permission: unknown) => typeof permission === 'string')
          || !(role.scope === 'global' || (role.scope === 'branch' && !!primaryBranchId && role.branch_id === primaryBranchId))) return null;
      return role as RoleDefRow;
    } catch (e) {
      console.warn('[AuthRepository] Failed to read cached roles matrix', e);
    }
    return null;
  }

  public static clearRolesMatrix(actorId?: string): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(ROLES_MATRIX_KEY);
        if (actorId) localStorage.removeItem(roleCacheKey(actorId));
      }
    } catch {
      // ignore
    }
  }

}
