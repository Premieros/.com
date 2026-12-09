import { describe, expect, it } from 'vitest';
import { MENU_ITEMS, SIDEBAR_SECTION_ORDER, sidebarSectionForItem } from '@/core/navigation/menu.config';
import { APP_ROUTES } from '@/core/navigation/routes';
import { readFileSync } from 'node:fs';

describe('Premier sidebar section organization', () => {
  it('keeps the visual sections in a predictable order', () => {
    expect(SIDEBAR_SECTION_ORDER).toEqual([
      'main', 'orders', 'delivery', 'customers', 'reports', 'inventory', 'procurement', 'catalog', 'finance', 'centers', 'marketplace', 'admin',
    ]);
  });

  it('uses stable distinct section icons regardless of visible child permissions', () => {
    const layout = readFileSync('src/components/Layout.tsx', 'utf8');
    const map = layout.split('const SECTION_ICONS: Record<SidebarSection, ReactNode> = {')[1]?.split('\n};')[0] ?? '';
    const entries = map.trim().split('\n').map(line => line.trim().replace(/,$/, '').split(': '));
    expect(entries.map(([section]) => section)).toEqual(SIDEBAR_SECTION_ORDER);
    expect(new Set(entries.map(([, icon]) => icon)).size).toBe(SIDEBAR_SECTION_ORDER.length);
    expect(layout.match(/SECTION_ICONS\[group\]/g)).toHaveLength(2);
    expect(layout).not.toContain('ICONS[items[0]?.icon]');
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
      label: { ar: 'الطلبات', en: 'Orders' },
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

  it('lists every canonical authenticated workspace under a sidebar section', () => {
    const contextualOrRedirects = new Set([
      'login', 'register', 'frontendV2', 'driveThru', 'manufacturingCenter', 'components',
      'recipes', 'productionUnits', 'reportView', 'accounting', 'employees', 'basicSettings',
      'customerOrder', 'customerTrack',
    ]);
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
