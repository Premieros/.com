import { describe, expect, it } from 'vitest';
import { APP_ROUTES } from '@/core/navigation/routes';
import { MENU_ITEMS, menuPermissionAllowed, menuRoutePermissionAllowed } from '@/core/navigation/menu.config';
import type { Permission } from '@/lib/permissionDefs';

const only=(...permissions: Permission[]) => (permission: Permission)=>permissions.includes(permission);
describe('shared menu destination permissions',()=>{
 it('allows a reconciliation-only finance center without granting accounts or treasury',()=>{
  const can=only('accounting.reconciliation.view');
  expect(menuRoutePermissionAllowed(APP_ROUTES.financeCenter, can)).toBe(true);
  expect(menuRoutePermissionAllowed(APP_ROUTES.reconciliation, can)).toBe(true);
  for(const route of [APP_ROUTES.treasury,APP_ROUTES.accounts,APP_ROUTES.journal,APP_ROUTES.payments]) expect(menuRoutePermissionAllowed(route,can)).toBe(false);
 });
 it('retains independent permissions and privileged visibility',()=>{
  const can=only('accounts.view');
  expect(menuRoutePermissionAllowed(APP_ROUTES.payments,can)).toBe(true);
  expect(menuRoutePermissionAllowed(APP_ROUTES.reconciliation,can)).toBe(false);
  const admin=MENU_ITEMS.find(item=>item.route===APP_ROUTES.superAdmin)!;
  expect(menuPermissionAllowed(admin,only('settings.manage'))).toBe(false);
  expect(menuPermissionAllowed(admin,only('settings.manage'),true,true)).toBe(true);
 });
 it('does not grant business records to roles with no relevant view permissions',()=>{
  expect(menuRoutePermissionAllowed(APP_ROUTES.businessRecords,only('dashboard.view'))).toBe(false);
  for (const permission of ['customers.view','suppliers.view','products.view'] as const) expect(menuRoutePermissionAllowed(APP_ROUTES.businessRecords,only(permission))).toBe(true);
 });
});
