import type { Permission } from '@/lib/permissions';
import type { TranslationKey } from '@/lib/i18n';
import { APP_ROUTES, type AppRoute } from './routes';

export type MenuGroup = 'main' | 'catalog' | 'centers' | 'admin';
export type MenuIcon =
  | 'dashboard' | 'pos' | 'products' | 'pricing' | 'productModifiers' | 'categories' | 'components' | 'rawMaterials' | 'recipes' | 'inventory' | 'warehouses' | 'transfers'
  | 'inventoryLedger' | 'stockCounts' | 'inventoryBatches' | 'stockValuation' | 'lowStockAlerts' | 'inventoryUnits' | 'wasteCenter' | 'kitchenDisplay' | 'kitchenStations' | 'costingCenter' | 'branches' | 'purchases' | 'customers' | 'suppliers' | 'expenses'
  | 'accounts' | 'payments' | 'openingBalances' | 'journal' | 'treasury' | 'reconciliation' | 'financialReports' | 'sales' | 'shifts' | 'reports' | 'users' | 'auditLog' | 'settings' | 'superAdmin' | 'importExport';

export interface MenuItemConfig {
  id: string;
  route: AppRoute;
  icon: MenuIcon;
  labelKey: TranslationKey;
  label?: { ar: string; en: string };
  permission?: Permission;
  permissionsAny?: Permission[];
  group: MenuGroup;
  sidebarSection?: SidebarSection;
  superAdminOnly?: boolean;
  ownerOnly?: boolean;
}

function workspaceLink(id: string, route: AppRoute, sidebarSection: SidebarSection, icon: MenuIcon, permission: Permission, ar: string, en: string): MenuItemConfig {
  return { id, route, sidebarSection, group: 'centers', icon, permission, labelKey: 'dashboard', label: { ar, en } };
}

export const MENU_GROUPS: Record<MenuGroup, { ar: string; en: string }> = {
  main: { ar: 'الرئيسية', en: 'Main' },
  catalog: { ar: 'تعريف الأصناف والإنتاج', en: 'Catalog & Production' },
  centers: { ar: 'إدارة العمليات', en: 'Management Centers' },
  admin: { ar: 'الإدارة العليا', en: 'Administration' },
};

/** The finance center is just navigation. Reconciliation-only users must
 * be able to open their authorized destination without accounts.view. */
export const FINANCE_CENTER_PERMISSIONS: Permission[] = ['accounts.view', 'expenses.view', 'sales.view', 'shifts.view', 'reports.view', 'reports.financial', 'reports.costing', 'accounting.reconciliation.view', 'accounting.opening_balances.view'];

export const MENU_ITEMS: MenuItemConfig[] = [
  { id: 'dashboard', route: APP_ROUTES.dashboard, icon: 'dashboard', labelKey: 'dashboard', permission: 'dashboard.view', group: 'main' },
  { id: 'pos', route: APP_ROUTES.pos, icon: 'pos', labelKey: 'pos', permission: 'pos.view', group: 'centers' },
  { id: 'kitchen-display', route: APP_ROUTES.kitchenDisplay, icon: 'kitchenDisplay', labelKey: 'kitchenDisplay', permission: 'pos.kds_view', group: 'centers' },
  { id: 'reports', route: APP_ROUTES.reports, icon: 'reports', labelKey: 'reports', label: { ar: 'التقارير', en: 'Reports' }, permissionsAny: ['reports.view', 'reports.financial'], group: 'main' },
  { id: 'business-records', route: APP_ROUTES.businessRecords, icon: 'customers', labelKey: 'customers', label: { ar: 'سجلات النشاط', en: 'Business Records' }, permissionsAny: ['customers.view', 'suppliers.view', 'products.view'], group: 'centers' },
  { id: 'customers', route: APP_ROUTES.customers, icon: 'customers', labelKey: 'customers', permission: 'customers.view', group: 'main' },
  { id: 'sales-invoices', route: APP_ROUTES.sales, icon: 'sales', labelKey: 'salesInvoices', label: { ar: 'فواتير المبيعات', en: 'Sales invoices' }, permission: 'sales.view', group: 'main' },
  { id: 'delivery', route: APP_ROUTES.delivery, icon: 'pos', labelKey: 'delivery', label: { ar: 'التوصيل', en: 'Delivery' }, permission: 'pos.view', group: 'main' },

  { id: 'operations-center', route: APP_ROUTES.operationsCenter, icon: 'pos', labelKey: 'orders', label: { ar: 'مركز العمليات', en: 'Operations Center' }, permission: 'dashboard.view', group: 'centers' },
  { id: 'inventory-center', route: APP_ROUTES.inventoryCenter, icon: 'inventory', labelKey: 'inventory', label: { ar: 'مركز المخزون', en: 'Inventory Center' }, permission: 'inventory.view', group: 'centers' },
  { id: 'stock-counts', route: APP_ROUTES.stockCounts, icon: 'stockCounts', labelKey: 'inventory', label: { ar: 'الجرد والتسويات', en: 'Stock Counts & Adjustments' }, permission: 'inventory.view', group: 'centers' },
  { id: 'opening-balances', route: APP_ROUTES.openingBalances, icon: 'openingBalances', labelKey: 'accounts', label: { ar: 'الأرصدة الافتتاحية', en: 'Opening Balances' }, permission: 'accounting.opening_balances.view', group: 'centers' },
  { id: 'procurement-center', route: APP_ROUTES.procurementCenter, icon: 'purchases', labelKey: 'purchases', label: { ar: 'مركز المشتريات', en: 'Procurement Center' }, permission: 'purchases.view', group: 'centers' },
  { id: 'people-center', route: APP_ROUTES.peopleCenter, icon: 'customers', labelKey: 'customers', label: { ar: 'مركز الأطراف', en: 'People Center' }, permissionsAny: ['customers.view', 'suppliers.view'], group: 'centers' },
  { id: 'finance-center', route: APP_ROUTES.financeCenter, icon: 'accounts', labelKey: 'reports', label: { ar: 'المركز المالي', en: 'Finance Center' }, permissionsAny: FINANCE_CENTER_PERMISSIONS, group: 'centers' },
  { id: 'administration-center', route: APP_ROUTES.administrationCenter, icon: 'settings', labelKey: 'settings', label: { ar: 'مركز الإدارة', en: 'Administration Center' }, permissionsAny: ['branches.manage', 'users.view', 'roles.permissions.manage', 'approvals.review', 'audit.view', 'settings.manage'], group: 'centers' },
  { id: 'integrations-hub', route: APP_ROUTES.integrations, icon: 'settings', labelKey: 'settings', label: { ar: 'التكاملات والربط', en: 'Integrations Hub' }, permission: 'settings.manage', group: 'centers' },
  { id: 'ai-connections', route: APP_ROUTES.aiConnections, icon: 'settings', labelKey: 'settings', label: { ar: 'ربط الذكاء الاصطناعي', en: 'Connect AI' }, sidebarSection: 'marketplace', group: 'centers' },

  { id: 'products', route: APP_ROUTES.products, icon: 'products', labelKey: 'products', permission: 'products.view', group: 'catalog' },
  { id: 'raw-materials', route: APP_ROUTES.rawMaterials, icon: 'rawMaterials', labelKey: 'rawMaterials', permission: 'raw_materials.view', group: 'catalog' },
  { id: 'manufactured-units', route: APP_ROUTES.inventoryUnits, icon: 'inventoryUnits', labelKey: 'rawMaterials', label: { ar: 'المصنّعات', en: 'Manufactured units' }, permission: 'raw_materials.view', group: 'catalog' },
  { id: 'production-orders', route: APP_ROUTES.production, icon: 'inventoryUnits', labelKey: 'rawMaterials', label: { ar: 'أوامر الإنتاج', en: 'Production orders' }, permission: 'production.view', group: 'catalog' },

  { id: 'super-admin', route: APP_ROUTES.superAdmin, icon: 'superAdmin', labelKey: 'superAdmin', permission: 'settings.manage', group: 'admin', superAdminOnly: true },

  workspaceLink('order-board', APP_ROUTES.orderBoard, 'orders', 'pos', 'floor_plan.view', 'لوحة الطلبات', 'Order board'),
  workspaceLink('active-orders', APP_ROUTES.floorPlan, 'orders', 'pos', 'floor_plan.view', 'الطلبات النشطة والطاولات', 'Active orders and tables'),
  workspaceLink('peak-hours', APP_ROUTES.orderHours, 'reports', 'reports', 'reports.view', 'أوقات الذروة', 'Peak hours'),
  workspaceLink('consumption-reports', APP_ROUTES.consumptionReport, 'reports', 'reports', 'reports.view', 'تقارير الاستهلاك', 'Consumption reports'),
  workspaceLink('financial-reports', APP_ROUTES.financialReports, 'reports', 'financialReports', 'reports.financial', 'التقارير المالية', 'Financial reports'),
  workspaceLink('month-review', APP_ROUTES.monthReview, 'reports', 'reports', 'reports.view', 'مراجعة نهاية الشهر', 'Month-end review'),
  workspaceLink('period-documents', APP_ROUTES.periodDocuments, 'reports', 'reports', 'reports.view', 'أدلة إقفال الفترة', 'Period close evidence'),
  workspaceLink('stock-health', APP_ROUTES.stockHealth, 'inventory', 'inventory', 'inventory.view', 'صحة المخزون', 'Stock health'),
  workspaceLink('stock-balances', APP_ROUTES.stockBalances, 'inventory', 'inventory', 'inventory.view', 'أرصدة المخزون', 'Stock balances'),
  workspaceLink('inventory', APP_ROUTES.inventory, 'inventory', 'inventory', 'inventory.view', 'الأصناف المخزنية', 'Inventory'),
  workspaceLink('warehouses', APP_ROUTES.warehouses, 'inventory', 'warehouses', 'warehouses.view', 'المستودعات', 'Warehouses'),
  workspaceLink('inventory-ledger', APP_ROUTES.inventoryLedger, 'inventory', 'inventoryLedger', 'inventory.ledger.view', 'حركات المخزون', 'Inventory movements'),
  workspaceLink('transfers', APP_ROUTES.transfers, 'inventory', 'transfers', 'inventory.view', 'التحويلات', 'Transfers'),
  workspaceLink('inventory-batches', APP_ROUTES.inventoryBatches, 'inventory', 'inventoryBatches', 'inventory.view', 'التشغيلات والصلاحية', 'Batches and expiry'),
  workspaceLink('stock-valuation', APP_ROUTES.stockValuation, 'inventory', 'stockValuation', 'inventory.ledger.view', 'تقييم المخزون', 'Stock valuation'),
  workspaceLink('low-stock-alerts', APP_ROUTES.lowStockAlerts, 'inventory', 'lowStockAlerts', 'inventory.view', 'تنبيهات نقص المخزون', 'Low stock alerts'),
  workspaceLink('waste', APP_ROUTES.wasteCenter, 'inventory', 'wasteCenter', 'waste.view', 'الهالك', 'Waste'),
  workspaceLink('purchase-invoices', APP_ROUTES.purchases, 'procurement', 'purchases', 'purchases.view', 'فواتير المشتريات', 'Purchase invoices'),
  workspaceLink('purchase-requests', APP_ROUTES.purchaseRequests, 'procurement', 'purchases', 'purchases.requests', 'طلبات الشراء', 'Purchase requests'),
  workspaceLink('purchase-rfqs', APP_ROUTES.rfqs, 'procurement', 'purchases', 'purchases.rfq', 'عروض الأسعار', 'Quotations'),
  workspaceLink('purchase-receiving', APP_ROUTES.receiving, 'procurement', 'purchases', 'purchases.receiving', 'الاستلام', 'Receiving'),
  workspaceLink('suppliers', APP_ROUTES.suppliers, 'procurement', 'suppliers', 'suppliers.view', 'الموردون', 'Suppliers'),
  workspaceLink('categories', APP_ROUTES.categories, 'catalog', 'categories', 'categories.view', 'التصنيفات', 'Categories'),
  workspaceLink('pricing', APP_ROUTES.pricing, 'catalog', 'pricing', 'products.view', 'الأسعار', 'Pricing'),
  workspaceLink('product-modifiers', APP_ROUTES.productModifiers, 'catalog', 'productModifiers', 'products.modifiers.manage', 'الإضافات', 'Modifiers'),
  workspaceLink('modifier-options', APP_ROUTES.productModifierOptions, 'catalog', 'productModifiers', 'products.modifiers.manage', 'خيارات الإضافات', 'Modifier options'),
  workspaceLink('treasury', APP_ROUTES.treasury, 'finance', 'treasury', 'accounts.view', 'الخزينة', 'Treasury'),
  workspaceLink('accounts', APP_ROUTES.accounts, 'finance', 'accounts', 'accounts.view', 'دليل الحسابات', 'Chart of accounts'),
  workspaceLink('journal', APP_ROUTES.journal, 'finance', 'journal', 'accounts.view', 'القيود اليومية', 'Journal'),
  workspaceLink('payments', APP_ROUTES.payments, 'finance', 'payments', 'accounts.view', 'التحصيل والسداد', 'Collections and payments'),
  workspaceLink('reconciliation', APP_ROUTES.reconciliation, 'finance', 'reconciliation', 'accounting.reconciliation.view', 'التسويات البنكية', 'Bank reconciliation'),
  workspaceLink('employee-receivables', APP_ROUTES.employeeReceivables, 'finance', 'accounts', 'accounts.view', 'ذمم الموظفين', 'Employee receivables'),
  workspaceLink('expenses', APP_ROUTES.expenses, 'finance', 'expenses', 'expenses.view', 'المصروفات', 'Expenses'),
  workspaceLink('shifts', APP_ROUTES.shifts, 'finance', 'shifts', 'shifts.view', 'الورديات', 'Shifts'),
  workspaceLink('costing', APP_ROUTES.costingCenter, 'finance', 'costingCenter', 'reports.costing', 'التكاليف', 'Costing'),
  workspaceLink('branches', APP_ROUTES.branches, 'centers', 'branches', 'branches.manage', 'الفروع', 'Branches'),
  workspaceLink('users', APP_ROUTES.users, 'centers', 'users', 'users.view', 'المستخدمون', 'Users'),
  workspaceLink('permissions', APP_ROUTES.permissions, 'centers', 'users', 'roles.permissions.manage', 'الصلاحيات', 'Permissions'),
  workspaceLink('approvals', APP_ROUTES.approvals, 'centers', 'auditLog', 'approvals.review', 'الموافقات', 'Approvals'),
  workspaceLink('audit-log', APP_ROUTES.auditLog, 'centers', 'auditLog', 'audit.view', 'سجل العمليات', 'Audit log'),
  workspaceLink('settings', APP_ROUTES.settings, 'centers', 'settings', 'settings.manage', 'الإعدادات', 'Settings'),
  workspaceLink('kitchen-stations', APP_ROUTES.kitchenStations, 'centers', 'kitchenStations', 'settings.manage', 'محطات المطبخ', 'Kitchen stations'),
  workspaceLink('system-health', APP_ROUTES.systemHealth, 'centers', 'settings', 'settings.manage', 'سلامة التشغيل ونشاط الفروع', 'System health and branch activity'),
  workspaceLink('import-export', APP_ROUTES.importExport, 'centers', 'importExport', 'settings.manage', 'الاستيراد والتصدير', 'Import and export'),
];

/**
 * Sidebar-only grouping. Existing routes and permission gates remain the
 * source of truth; this only reorganizes already-visible links.
 */
export type SidebarSection = MenuGroup | 'orders' | 'customers' | 'delivery' | 'reports' | 'inventory' | 'procurement' | 'finance' | 'marketplace';

export const SIDEBAR_SECTION_ORDER: readonly SidebarSection[] = [
  'main', 'orders', 'delivery', 'catalog', 'inventory', 'procurement', 'customers', 'finance', 'reports', 'centers', 'marketplace', 'admin',
] as const;

export function sidebarSectionForItem(item: Pick<MenuItemConfig, 'id' | 'group' | 'sidebarSection'>): SidebarSection {
  if (item.sidebarSection) return item.sidebarSection;
  if (item.id === 'integrations-hub') return 'marketplace';
  if (item.id === 'delivery') return 'delivery';
  if (['sales-invoices', 'pos', 'kitchen-display', 'operations-center'].includes(item.id)) return 'orders';
  if (['customers', 'people-center', 'business-records'].includes(item.id)) return 'customers';
  if (item.id === 'reports') return 'reports';
  if (item.id === 'inventory-center' || item.id === 'stock-counts') return 'inventory';
  if (item.id === 'procurement-center') return 'procurement';
  if (item.id === 'finance-center' || item.id === 'opening-balances') return 'finance';
  return item.group;
}

/** Shared presentation gate for sidebar and contextual destinations.
 * Route, API and RLS authorization remain independent and authoritative. */
export function menuPermissionAllowed(item: MenuItemConfig, can: (permission: Permission) => boolean, isSuperAdmin = false, isAdmin = false): boolean {
  return (!item.permission || can(item.permission)) &&
    (!item.permissionsAny || item.permissionsAny.some(can)) &&
    (!item.superAdminOnly || isSuperAdmin) &&
    (!item.ownerOnly || isAdmin);
}

export function menuRoutePermissionAllowed(route: AppRoute, can: (permission: Permission) => boolean): boolean {
  const item = MENU_ITEMS.find(entry => entry.route === route);
  return !!item && menuPermissionAllowed(item, can);
}
