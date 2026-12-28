import { SIDEBAR_SECTION_ORDER, sidebarSectionForItem, type MenuItemConfig, type SidebarSection } from './menu.config';

// Home remains a direct link. The operational departments are independent
// presentation groups; MENU_ITEMS and its existing authorization are unchanged.
export type NavigationSection = 'main' | 'sales' | 'orders' | 'catalog' | 'production' | 'inventory' | 'procurement' | 'customers' | 'finance' | 'reports' | 'centers' | 'settings';
export const NAVIGATION_SECTION_ORDER: readonly NavigationSection[] = [
  'main', 'sales', 'orders', 'catalog', 'production', 'inventory', 'procurement', 'customers', 'finance', 'reports', 'centers', 'settings',
];

const presentationSections: Record<SidebarSection, NavigationSection> = {
  main: 'main', orders: 'orders', delivery: 'orders', catalog: 'catalog',
  inventory: 'inventory', procurement: 'procurement', customers: 'customers',
  finance: 'finance', reports: 'reports', centers: 'centers', marketplace: 'settings', admin: 'centers',
};

const independentItems: Partial<Record<string, NavigationSection>> = {
  pos: 'sales', 'sales-invoices': 'sales',
  'manufactured-units': 'production', 'production-orders': 'production',
  settings: 'settings', 'kitchen-stations': 'settings', 'import-export': 'settings',
};

const dailyLinks = new Set([
  'dashboard', 'pos', 'kitchen-display', 'active-orders', 'sales-invoices', 'delivery',
  'products', 'raw-materials', 'manufactured-units', 'production-orders',
  'stock-balances', 'transfers', 'stock-counts', 'purchase-invoices', 'purchase-requests', 'suppliers',
  'customers', 'business-records',
  'treasury', 'expenses', 'payments', 'shifts', 'reports', 'financial-reports',
  'branches', 'users', 'approvals', 'settings',
]);

const priority = new Map([
  'pos', 'active-orders', 'kitchen-display', 'sales-invoices', 'delivery',
  'stock-balances', 'transfers', 'stock-counts', 'purchase-invoices', 'purchase-requests', 'suppliers',
  'treasury', 'expenses', 'payments', 'shifts', 'reports', 'financial-reports',
].map((id, index) => [id, index]));

export function navigationSectionForItem(item: MenuItemConfig): NavigationSection {
  return independentItems[item.id] ?? presentationSections[sidebarSectionForItem(item)];
}

export function organizeNavigation(items: readonly MenuItemConfig[]) {
  const result: Partial<Record<NavigationSection, MenuItemConfig[]>> = {};
  for (const item of items) {
    const section = navigationSectionForItem(item);
    (result[section] ??= []).push(item);
  }
  for (const bucket of Object.values(result)) {
    bucket.sort((a, b) => Number(dailyLinks.has(b.id)) - Number(dailyLinks.has(a.id))
      || (priority.get(a.id) ?? 999) - (priority.get(b.id) ?? 999));
  }
  return result;
}

export function navigationSectionOrder(saved: unknown, role?: string): NavigationSection[] {
  const legacyDefault = 'main,orders,delivery,customers,reports,inventory,procurement,catalog,finance,centers,marketplace,admin';
  const priorOrder = ['main', 'orders', 'catalog', 'inventory', 'customers', 'finance', 'centers'];
  const defaults = role === 'cashier' ? ['sales', 'main', ...NAVIGATION_SECTION_ORDER] as const
    : role === 'accountant' ? ['finance', 'main', ...NAVIGATION_SECTION_ORDER] as const : NAVIGATION_SECTION_ORDER;
  const valid = Array.isArray(saved) ? saved.filter((value): value is NavigationSection | SidebarSection =>
    typeof value === 'string' && (NAVIGATION_SECTION_ORDER.includes(value as NavigationSection) || SIDEBAR_SECTION_ORDER.includes(value as SidebarSection))) : [];
  const priorRoleDefault = role === 'cashier' ? ['orders', 'main', ...priorOrder]
    : role === 'accountant' ? ['finance', 'main', ...priorOrder] : priorOrder;
  if (!valid.length || valid.join(',') === legacyDefault || valid.join(',') === SIDEBAR_SECTION_ORDER.join(',')
    || valid.join(',') === [...new Set(priorRoleDefault)].join(',') || valid.join(',') === priorOrder.join(',')) {
    return [...new Set(defaults)];
  }

  // Keep customized saved ordering. Legacy sections expand in place so that
  // those users retain their department order, while new preferences keep
  // independent sections exactly where the user chose.
  const hasNewSections = valid.some(section => section === 'sales' || section === 'production' || section === 'settings');
  const mapped = valid.map(section => NAVIGATION_SECTION_ORDER.includes(section as NavigationSection)
    ? section as NavigationSection : presentationSections[section as SidebarSection]);
  const expanded = hasNewSections ? mapped : mapped.flatMap<NavigationSection>(section => {
    if (section === 'orders') return ['sales', 'orders'] as const;
    if (section === 'catalog') return ['catalog', 'production'] as const;
    if (section === 'inventory' && !mapped.includes('procurement')) return ['inventory', 'procurement'] as const;
    if (section === 'finance' && !mapped.includes('reports')) return ['finance', 'reports'] as const;
    if (section === 'centers' && !mapped.includes('settings')) return ['centers', 'settings'] as const;
    return [section];
  });
  return [...new Set([...expanded, ...NAVIGATION_SECTION_ORDER])];
}
