import { describe, expect, it } from 'vitest';
import { MENU_ITEMS, SIDEBAR_SECTION_ORDER, sidebarSectionForItem } from '@/core/navigation/menu.config';
import { NAVIGATION_SECTION_ORDER, organizeNavigation, navigationSectionOrder } from '@/core/navigation/sidebarPresentation';
import { DEFAULT_ROLE_PERMISSIONS } from '@/lib/permissionDefs';
import { APP_ROUTES } from '@/core/navigation/routes';
import { readFileSync } from 'node:fs';

describe('Premier sidebar section organization', () => {
  it('keeps the visual sections in a predictable order', () => {
    expect(SIDEBAR_SECTION_ORDER).toEqual([
      'main', 'orders', 'delivery', 'catalog', 'inventory', 'procurement', 'customers', 'finance', 'reports', 'centers', 'marketplace', 'admin',
    ]);
  });

  it('groups reports and inventory workspaces under their own expandable headings', () => {
    const group = (id: string) => {
      const item = MENU_ITEMS.find((candidate) => candidate.id === id);
      if (!item) throw new Error('Missing menu item: ' + id);
      return sidebarSectionForItem(item);
    };
    expect(group('dashboard')).toBe('main');
    expect(group('sales-invoices')).toBe('orders');
    expect(group('delivery')).toBe('delivery');
    expect(group('pos')).toBe('orders');
    expect(group('kitchen-display')).toBe('orders');
    expect(group('operations-center')).toBe('orders');
    expect(group('customers')).toBe('customers');
    expect(group('people-center')).toBe('customers');
    expect(group('business-records')).toBe('customers');
    expect(group('reports')).toBe('reports');
    expect(group('inventory-center')).toBe('inventory');
    expect(group('stock-counts')).toBe('inventory');
    expect(group('procurement-center')).toBe('procurement');
    expect(group('products')).toBe('catalog');
    expect(group('raw-materials')).toBe('catalog');
    expect(group('finance-center')).toBe('finance');
    expect(group('integrations-hub')).toBe('marketplace');
    expect(group('ai-connections')).toBe('marketplace');
    const aiLink = MENU_ITEMS.find(item => item.id === 'ai-connections');
    expect(aiLink?.route).toBe(APP_ROUTES.aiConnections);
    expect(aiLink?.permission).toBeUndefined();
    expect(aiLink?.superAdminOnly).toBeUndefined();
    expect(MENU_ITEMS.find((item) => item.id === 'sales-invoices')).toMatchObject({
      route: '/sales', permission: 'sales.view',
    });
    expect(MENU_ITEMS.find((item) => item.id === 'customers')).toMatchObject({
      route: '/customers', permission: 'customers.view',
    });
    expect(group('super-admin')).toBe('admin');
  });

  it('keeps existing primary destinations and permissions', () => {
    expect(MENU_ITEMS.find((item) => item.id === 'delivery')).toMatchObject({
      route: '/delivery', permission: 'pos.view',
    });
    expect(MENU_ITEMS.find((item) => item.id === 'sales-invoices')).toMatchObject({
      label: { ar: 'فواتير المبيعات', en: 'Sales invoices' },
      route: '/sales', permission: 'sales.view',
    });
  });

  it('keeps POS in the Orders section without repeating its shortcut', () => {
    const layout = readFileSync('src/components/Layout.tsx', 'utf8');
    expect(layout).not.toContain('data-testid="header-pos-shortcut"');
    expect(layout).toContain("const canOpenPos = visibleItems.some((item) => item.id === 'pos')");
    expect(layout).not.toContain("if (item.id === 'pos') return acc");
    expect(MENU_ITEMS.find((item) => item.id === 'pos')).toMatchObject({
      route: '/pos', permission: 'pos.view',
    });
  });

  it('reorganizes without hiding, duplicating or modifying any link', () => {
    const ids = MENU_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(MENU_ITEMS.map((item) => item.route)).size).toBe(MENU_ITEMS.length);
    const routed = MENU_ITEMS.flatMap((item) => SIDEBAR_SECTION_ORDER
      .filter((section) => sidebarSectionForItem(item) === section)
      .map(() => item.id));
    expect(routed).toEqual(ids);
  });

  it('exposes six departments and the home shortcut without dropping any route', () => {
    expect(NAVIGATION_SECTION_ORDER).toEqual(['main', 'orders', 'catalog', 'inventory', 'customers', 'finance', 'centers']);
    const grouped = organizeNavigation(MENU_ITEMS);
    const ids = Object.values(grouped).flatMap(bucket => bucket.map(item => item.id));
    expect([...ids].sort()).toEqual(MENU_ITEMS.map(item => item.id).sort());
    expect(grouped.orders?.map(item => item.id)).toContain('delivery');
    expect(grouped.inventory?.map(item => item.id)).toContain('purchase-invoices');
    expect(grouped.finance?.map(item => item.id)).toContain('reports');
    expect(grouped.finance?.map(item => item.id)).toContain('month-review');
  });

  it('does not add navigation links or hide permitted links for a restricted role', () => {
    const allowed = MENU_ITEMS.filter(item => ['pos', 'inventory-ledger'].includes(item.id));
    const sections = organizeNavigation(allowed);
    expect(Object.keys(sections)).toEqual(['orders', 'inventory']);
    expect(sections.inventory?.map(item => item.id)).toEqual(['inventory-ledger']);
  });

  it.each(['cashier', 'accountant', 'branch_manager'] as const)('keeps the exact permitted destinations for %s', role => {
    const granted = new Set(DEFAULT_ROLE_PERMISSIONS[role]);
    const allowed = MENU_ITEMS.filter(item => !item.superAdminOnly
      && (!item.permission || granted.has(item.permission))
      && (!item.permissionsAny || item.permissionsAny.some(permission => granted.has(permission))));
    const sections = organizeNavigation(allowed);
    const ids = Object.values(sections).flatMap(bucket => bucket.map(item => item.id));
    expect([...ids].sort()).toEqual(allowed.map(item => item.id).sort());
    if (role === 'cashier') {
      expect(sections.orders?.[0].id).toBe('pos');
      expect(ids).not.toContain('treasury');
    } else if (role === 'accountant') {
      expect(sections.finance?.[0].id).toBe('treasury');
      expect(ids).not.toContain('pos');
    } else {
      expect(sections.main?.[0].id).toBe('dashboard');
      expect(ids).not.toContain('super-admin');
    }
  });

  it('orders by role on first use and retains the order of consolidated custom sections', () => {
    expect(navigationSectionOrder([], 'cashier')[0]).toBe('orders');
    expect(navigationSectionOrder([], 'accountant')[0]).toBe('finance');
    expect(navigationSectionOrder([], 'super_admin')[0]).toBe('main');
    expect(navigationSectionOrder(['reports', 'delivery', 'finance', 'procurement']).slice(0, 3))
      .toEqual(['finance', 'orders', 'inventory']);
  });

  it('lists every canonical authenticated workspace under a sidebar section', () => {
    const contextualOrRedirects = new Set([
      'login', 'register', 'frontendV2', 'driveThru', 'manufacturingCenter', 'components',
      'recipes', 'productionUnits', 'reportView', 'accounting', 'employees', 'basicSettings',
      'customerOrder', 'customerTrack',
      // Customer service is an authenticated header-only destination, not a duplicate sidebar link.
      'assistantChat',
    ]);
    // The authenticated help entry is deliberately in the shared header.
    const layout = readFileSync('src/components/Layout.tsx', 'utf8');
    expect(layout).toContain('to={APP_ROUTES.assistantChat} data-testid="header-customer-service"');
    expect(MENU_ITEMS.filter(item => item.route === APP_ROUTES.assistantChat)).toHaveLength(0);
    const routed = new Set(MENU_ITEMS.map(item => item.route));
    expect(Object.entries(APP_ROUTES)
      .filter(([key, route]) => !contextualOrRedirects.has(key) && !routed.has(route))
      .map(([key]) => key)).toEqual([]);
    expect(MENU_ITEMS.filter(item => sidebarSectionForItem(item) === 'reports').map(item => item.route)).toEqual([
      APP_ROUTES.reports, APP_ROUTES.orderHours, APP_ROUTES.consumptionReport,
      APP_ROUTES.financialReports, APP_ROUTES.monthReview, APP_ROUTES.periodDocuments,
    ]);
  });
});
