import { describe, expect, it } from 'vitest';
import { APP_ROUTES } from '@/core/navigation/routes';
import { ADMIN_REGISTER_ROUTES, CONFIG_NAVIGATION_ROUTES, isAdminRegisterWorkspace, isConfigNavigationWorkspace } from '@/components/design/adminRegisterWorkspace';
import { isCatalogSupplyWorkspace } from '@/components/design/catalogSupplyWorkspace';
import { isFinanceRegisterWorkspace } from '@/components/design/financeRegisterWorkspace';

describe('administration and settings visual boundary', () => {
  it('covers only the seven registers and three navigation-only mixed consoles', () => {
    expect(new Set(ADMIN_REGISTER_ROUTES).size).toBe(7);
    expect(new Set(CONFIG_NAVIGATION_ROUTES).size).toBe(3);
    for (const path of Object.values(APP_ROUTES)) {
      expect(isAdminRegisterWorkspace(path), path).toBe(ADMIN_REGISTER_ROUTES.includes(path));
      expect(isConfigNavigationWorkspace(path), path).toBe(CONFIG_NAVIGATION_ROUTES.includes(path));
    }
    for (const path of [...ADMIN_REGISTER_ROUTES, ...CONFIG_NAVIGATION_ROUTES]) {
      expect(isCatalogSupplyWorkspace(path), path).toBe(false);
      expect(isFinanceRegisterWorkspace(path), path).toBe(false);
    }
    for (const path of CONFIG_NAVIGATION_ROUTES) expect(isAdminRegisterWorkspace(path), path).toBe(false);
    for (const path of ['/audit-log', '/reports', '/financial-reports', '/system-health', '/kitchen-stations', '/pos', '/sales', '/settings/printers']) {
      expect(isAdminRegisterWorkspace(path), path).toBe(false);
      expect(isConfigNavigationWorkspace(path), path).toBe(false);
    }
  });
});
