import { describe, expect, it } from 'vitest';
import { APP_ROUTES } from '@/core/navigation/routes';
import { MENU_ITEMS, FINANCE_CENTER_PERMISSIONS, menuRoutePermissionAllowed } from '@/core/navigation/menu.config';
import { DEFAULT_ROLE_PERMISSIONS, type Permission } from '@/lib/permissionDefs';
import { expandPermissionDependencies, permissionContract } from '@/lib/permissionContracts';
import { moduleForRoute } from '@/core/modules/module.config';

describe('stock count and opening balance navigation', () => {
  it('makes stock counts independently visible with inventory permissions', () => {
    const menu = MENU_ITEMS.find(item => item.id === 'stock-counts');
    expect(menu).toMatchObject({
      route: APP_ROUTES.stockCounts,
      permission: 'inventory.view',
      label: { ar: 'الجرد والتسويات', en: 'Stock Counts & Adjustments' },
    });
    expect(moduleForRoute(APP_ROUTES.stockCounts)).toBe('inventory');
  });

  it('makes opening balances independently visible behind accounting permissions', () => {
    const menu = MENU_ITEMS.find(item => item.id === 'opening-balances');
    expect(menu).toMatchObject({
      route: APP_ROUTES.openingBalances,
      permission: 'accounting.opening_balances.view',
      label: { ar: 'الأرصدة الافتتاحية', en: 'Opening Balances' },
    });
    expect(moduleForRoute(APP_ROUTES.openingBalances)).toBe('accounting');
  });

  it('does not expand broad accounting rights into opening balance rights, while preserving applicable role defaults', () => {
    const view = 'accounting.opening_balances.view' as const;
    const post = 'accounting.opening_balances.post' as const;
    expect(expandPermissionDependencies(['accounts.manage'])).not.toContain(view);
    expect(expandPermissionDependencies(['accounts.manage'])).not.toContain(post);
    expect(expandPermissionDependencies([post])).toEqual(expect.arrayContaining([view,post]));
    expect(permissionContract(post).requires).toEqual([view]);
    expect(FINANCE_CENTER_PERMISSIONS).toContain(view);
    expect(menuRoutePermissionAllowed(APP_ROUTES.openingBalances,(p:Permission)=>p==='accounts.view')).toBe(false);
    expect(menuRoutePermissionAllowed(APP_ROUTES.openingBalances,(p:Permission)=>p===view)).toBe(true);
    for (const perms of Object.values(DEFAULT_ROLE_PERMISSIONS)) {
      expect(perms.includes(view)).toBe(perms.includes('accounts.view'));
      expect(perms.includes(post)).toBe(perms.includes('accounts.manage'));
    }
  });
});
