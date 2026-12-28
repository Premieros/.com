import { describe, expect, it } from 'vitest';
import { APP_ROUTES } from '@/core/navigation/routes';
import { CATALOG_SUPPLY_WORKSPACE_ROUTES, isCatalogSupplyWorkspace } from '@/components/design/catalogSupplyWorkspace';

describe('catalog/supply presentation scope', () => {
  it('includes each explicitly reviewed register and product detail/setup', () => {
    expect(new Set(CATALOG_SUPPLY_WORKSPACE_ROUTES).size).toBe(CATALOG_SUPPLY_WORKSPACE_ROUTES.length);
    for (const route of CATALOG_SUPPLY_WORKSPACE_ROUTES) expect(isCatalogSupplyWorkspace(route), route).toBe(true);
    expect(isCatalogSupplyWorkspace('/products/setup')).toBe(true);
    expect(isCatalogSupplyWorkspace('/products/demo-item')).toBe(true);
  });
  it('does not extend the presentation to other named destinations', () => {
    for (const route of Object.values(APP_ROUTES)) {
      expect(isCatalogSupplyWorkspace(route), route).toBe(CATALOG_SUPPLY_WORKSPACE_ROUTES.includes(route));
    }
    for (const route of ['/reports/sales-by-branch', '/reports/inventory', '/financial-reports/ledger',
      '/pos/fixture', '/sales/fixture', '/products/fixture/other', '/purchases/unknown', '/settings/printers']) {
      expect(isCatalogSupplyWorkspace(route), route).toBe(false);
    }
  });
});
