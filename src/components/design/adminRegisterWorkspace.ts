import { APP_ROUTES } from '@/core/navigation/routes';

// The administration center can embed audit, system health, settings and
// kitchen stations. Only its navigation chrome is eligible, never the child
// content. Settings and the super-admin hub also contain printer controls.
export const ADMIN_REGISTER_ROUTES: readonly string[] = [
  APP_ROUTES.branches, APP_ROUTES.users, APP_ROUTES.approvals, APP_ROUTES.permissions,
  APP_ROUTES.integrations, APP_ROUTES.aiConnections, APP_ROUTES.importExport,
];
export const CONFIG_NAVIGATION_ROUTES: readonly string[] = [
  APP_ROUTES.administrationCenter, APP_ROUTES.settings, APP_ROUTES.superAdmin,
];
export function isAdminRegisterWorkspace(pathname: string): boolean {
  return ADMIN_REGISTER_ROUTES.includes(pathname);
}
export function isConfigNavigationWorkspace(pathname: string): boolean {
  return CONFIG_NAVIGATION_ROUTES.includes(pathname);
}
