import { SIDEBAR_SECTION_ORDER, sidebarSectionForItem, type MenuItemConfig, type SidebarSection } from './menu.config';

// "Home" is a direct link, not a seventh expandable department.
export type NavigationSection = 'main' | 'orders' | 'catalog' | 'inventory' | 'customers' | 'finance' | 'centers';
export const NAVIGATION_SECTION_ORDER: readonly NavigationSection[] = ['main', 'orders', 'catalog', 'inventory', 'customers', 'finance', 'centers'];

const consolidatedSections: Record<SidebarSection, NavigationSection> = {
  main: 'main', orders: 'orders', delivery: 'orders', catalog: 'catalog',
  inventory: 'inventory', procurement: 'inventory', customers: 'customers',
  finance: 'finance', reports: 'finance', centers: 'centers', marketplace: 'centers', admin: 'centers',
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
  return consolidatedSections[sidebarSectionForItem(item)];
}

export function organizeNavigation(items: readonly MenuItemConfig[]) {
  const result: Partial<Record<NavigationSection, { daily: MenuItemConfig[]; more: MenuItemConfig[] }>> = {};
  for (const item of items) {
    const section = navigationSectionForItem(item);
    const bucket = result[section] ??= { daily: [], more: [] };
    (dailyLinks.has(item.id) ? bucket.daily : bucket.more).push(item);
  }
  for (const bucket of Object.values(result)) {
    bucket.daily.sort((a, b) => (priority.get(a.id) ?? 999) - (priority.get(b.id) ?? 999));
    // Don't introduce an unnecessary click if this role has no daily links in a section.
    if (bucket.daily.length === 0) bucket.daily = bucket.more.splice(0);
  }
  return result;
}

export function navigationSectionOrder(saved: unknown, role?: string): NavigationSection[] {
  const previousDefault = 'main,orders,delivery,customers,reports,inventory,procurement,catalog,finance,centers,marketplace,admin';
  const valid = Array.isArray(saved) ? saved.filter((value): value is SidebarSection => SIDEBAR_SECTION_ORDER.includes(value)) : [];
  const defaultOrder = role === 'cashier' ? ['orders', 'main'] as const
    : role === 'accountant' ? ['finance', 'main'] as const : ['main'] as const;
  if (!valid.length || valid.join(',') === previousDefault || valid.join(',') === SIDEBAR_SECTION_ORDER.join(',')) {
    return [...new Set([...defaultOrder, ...NAVIGATION_SECTION_ORDER])];
  }
  return [...new Set([...valid.map(section => consolidatedSections[section]), ...NAVIGATION_SECTION_ORDER])];
}
