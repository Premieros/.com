import './premierWorkspaceClivo.css';
import './design/premierFluidWorkspace.css';
import './design/premierCatalogSupplyWorkspace.css';
import { isCatalogSupplyWorkspace } from './design/catalogSupplyWorkspace';
import { isFinanceRegisterWorkspace } from './design/financeRegisterWorkspace';
import { isAdminRegisterWorkspace, isConfigNavigationWorkspace } from './design/adminRegisterWorkspace';
import { WorkspaceDisclosure, WorkspaceFilterTarget, WorkspacePrimaryActionTarget, WorkspaceScrollRow, WorkspaceTitleTarget, WorkspaceToolbarTarget } from './WorkspaceToolbar';
import { useBranchWebsitePublication } from '@/features/qr/useBranchWebsitePublication';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, ArrowDown, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, Boxes, Building2,
  ChevronDown, ClipboardCheck, Globe, GripVertical, Headphones, HelpCircle, Keyboard, Landmark,
  LayoutDashboard, LogOut, Menu, Moon, Package, Plus, Settings,
  ShoppingCart, SlidersHorizontal, Sun, Tags, Truck, Users, X,
} from 'lucide-react';
import { useLanguage } from '../context/LanguageContext';
import { useTheme } from '../context/ThemeContext';
import { useAuth } from '../context/AuthContext';
import { useCan, isAdminRole } from '../lib/permissions';
import { useBranchFilter } from '../lib/useBranchFilter';
import { BranchScopeSelector } from './BranchScopeSelector';
import { useActiveOrderCount } from '../features/pos/hooks/useActiveOrderCount';
import { Logo } from './Logo';
import { ApprovalInbox } from './ApprovalInbox';
import { APP_ROUTES } from '@/core/navigation/routes';
import { workspaceSectionForPath } from '@/core/navigation/workspaceSections';
import { prefetchAppRoute } from '@/core/navigation/prefetch';
import { MENU_ITEMS, menuPermissionAllowed, type MenuItemConfig } from '@/core/navigation/menu.config';
import { navigationSectionForItem, navigationSectionOrder, organizeNavigation, NAVIGATION_SECTION_ORDER, type NavigationSection } from '@/core/navigation/sidebarPresentation';
import { CommandPalette, CommandPaletteTrigger } from './CommandPalette';
import { Modal } from './Modal';
import { useToast } from './Toast';
import { OfflineStatusIndicator } from './OfflineStatusIndicator';
import { ReturnContextBanner } from '@/core/guard/ReturnContextBanner';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { businessMenuLabel } from '@/core/organizations/businessRuntime';
import { moduleForPath } from '@/core/modules/module.config';
import { useCustomerSupport } from '@/context/CustomerSupportContext';
import { useBranchScope } from '@/lib/branchScope';

// Explicit back-office only. Dashboard contents, POS/KDS, printing and
// untouched routes retain their existing visual presentation.
const FLUID_WORKSPACE_ROUTES = new Set<string>([
  APP_ROUTES.products, APP_ROUTES.categories, APP_ROUTES.inventoryUnits,
  APP_ROUTES.rawMaterials, APP_ROUTES.inventoryBatches, APP_ROUTES.inventoryLedger,
  APP_ROUTES.lowStockAlerts, APP_ROUTES.stockCounts, APP_ROUTES.stockHealth,
  APP_ROUTES.transfers, APP_ROUTES.warehouses, APP_ROUTES.wasteCenter,
  APP_ROUTES.stockBalances, APP_ROUTES.stockValuation, APP_ROUTES.production,
  APP_ROUTES.pricing, APP_ROUTES.purchases, APP_ROUTES.purchaseRequests,
  APP_ROUTES.rfqs, APP_ROUTES.receiving, APP_ROUTES.sales,
  APP_ROUTES.reports, APP_ROUTES.reportView, APP_ROUTES.financialReports,
  APP_ROUTES.customers, APP_ROUTES.suppliers, APP_ROUTES.businessRecords,
  APP_ROUTES.accounts, APP_ROUTES.payments, APP_ROUTES.treasury, APP_ROUTES.journal,
  APP_ROUTES.reconciliation, APP_ROUTES.employeeReceivables, APP_ROUTES.openingBalances,
  APP_ROUTES.expenses, APP_ROUTES.shifts, APP_ROUTES.branches, APP_ROUTES.users, APP_ROUTES.auditLog,
  APP_ROUTES.costingCenter, APP_ROUTES.inventory, APP_ROUTES.productModifiers, APP_ROUTES.productModifierOptions,
  APP_ROUTES.approvals, APP_ROUTES.permissions, APP_ROUTES.systemHealth, APP_ROUTES.importExport,
  APP_ROUTES.integrations, APP_ROUTES.aiConnections, APP_ROUTES.assistantChat,
  APP_ROUTES.orderHours, APP_ROUTES.consumptionReport, APP_ROUTES.monthReview, APP_ROUTES.periodDocuments,
]);

// The only reviewed parameterized route is product detail/setup; no
// wildcard extends the opt-in to POS, settings or other feature routes.
function usesFluidWorkspace(pathname: string) {
  return FLUID_WORKSPACE_ROUTES.has(pathname) || /^\/products\/[^/]+$/.test(pathname);
}

// Sections are real route links, not duplicate in-page tab state. Exclude
// the operation-critical screens and device settings from new navigation.
const SECTION_NAV_EXCLUDED = new Set<string>([
  APP_ROUTES.dashboard, APP_ROUTES.pos, APP_ROUTES.kitchenDisplay,
  APP_ROUTES.floorPlan, APP_ROUTES.orderBoard, APP_ROUTES.delivery,
  APP_ROUTES.kitchenStations, APP_ROUTES.settings,
  APP_ROUTES.inventoryCenter, APP_ROUTES.procurementCenter, APP_ROUTES.financeCenter, APP_ROUTES.peopleCenter, APP_ROUTES.administrationCenter,
]);
const SECTION_TITLES: Partial<Record<string, readonly [string, string]>> = {
  [APP_ROUTES.products]: ['الأصناف والإنتاج', 'Catalog & production'],
  [APP_ROUTES.sales]: ['المبيعات والطلبات', 'Sales & orders'],
  [APP_ROUTES.inventoryCenter]: ['المخزون', 'Inventory'],
  [APP_ROUTES.procurementCenter]: ['المشتريات', 'Purchasing'],
  [APP_ROUTES.customers]: ['الأطراف والعملاء', 'People & customers'],
  [APP_ROUTES.financeCenter]: ['المالية', 'Finance'],
  [APP_ROUTES.reports]: ['التقارير', 'Reports'],
  [APP_ROUTES.administrationCenter]: ['الإدارة', 'Administration'],
};

const SIDEBAR_ICONS = {
  main: LayoutDashboard,
  sales: ShoppingCart,
  orders: ClipboardCheck,
  catalog: Tags,
  production: Package,
  inventory: Boxes,
  procurement: Truck,
  customers: Users,
  finance: Landmark,
  reports: Activity,
  centers: Building2,
  settings: Settings,
} satisfies Record<NavigationSection, typeof LayoutDashboard>;

function readSidebarPreference<T>(key: string, fallback: T): unknown {
  try {
    return JSON.parse(window.localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}

function saveSidebarPreference(key: string, value: unknown) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Customization remains usable in memory when browser storage is unavailable.
  }
}

export function Layout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  return <AccountLayout key={user?.id ?? 'guest'}>{children}</AccountLayout>;
}

function AccountLayout({ children }: { children: ReactNode }) {
  const { t, lang, setLang, lockLanguagePreference } = useLanguage();
  const { theme, toggleTheme, saveThemePreference } = useTheme();
  const { user, signOut } = useAuth();
  const customerSupport = useCustomerSupport();
  const can = useCan();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileSidebarOpenButton = useRef<HTMLButtonElement>(null);
  const mobileSidebarCloseButton = useRef<HTMLButtonElement>(null);
  const mobileSidebarRef = useRef<HTMLElement>(null);
  const mainContentRef = useRef<HTMLElement>(null);
  const dismissMobileSidebar = useCallback(() => {
    setMobileOpen(false);
    mobileSidebarOpenButton.current?.focus({ preventScroll: true });
  }, []);
  const [quickNewOpen, setQuickNewOpen] = useState(false);
  const { show } = useToast();
  const [accountOpen, setAccountOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const accountOpenedFromDrawer = useRef(false);
  const helpOpenedFromDrawer = useRef(false);
  const closeAccount = useCallback(() => {
    setAccountOpen(false);
    if (accountOpenedFromDrawer.current) {
      accountOpenedFromDrawer.current = false;
      requestAnimationFrame(() => mobileSidebarOpenButton.current?.focus({ preventScroll: true }));
    }
  }, []);
  const closeHelp = useCallback(() => {
    setHelpOpen(false);
    if (helpOpenedFromDrawer.current) {
      helpOpenedFromDrawer.current = false;
      requestAnimationFrame(() => mobileSidebarOpenButton.current?.focus({ preventScroll: true }));
    }
  }, []);
  const quickNewRef = useRef<HTMLDivElement>(null);
  const [primaryActionTarget, setPrimaryActionTarget] = useState<HTMLDivElement | null>(null);
  const [titleTarget, setTitleTarget] = useState<HTMLDivElement | null>(null);
  const [filterTarget, setFilterTarget] = useState<HTMLDivElement | null>(null);
  const [toolbarTarget, setToolbarTarget] = useState<HTMLDivElement | null>(null);
  const preferenceKey = `premier:sidebar:${user?.id ?? 'guest'}`;
  const [desktopSidebarPreference, setDesktopSidebarHidden] = useState<boolean | null>(() => {
    const saved = readSidebarPreference(`${preferenceKey}:hidden`, null);
    return typeof saved === 'boolean' ? saved : null;
  });
  // Keep the same sidebar mode on every route; the user's saved preference wins.
  const fluidWorkspace = usesFluidWorkspace(location.pathname);
  const centerWorkspace = [APP_ROUTES.inventoryCenter,APP_ROUTES.procurementCenter,APP_ROUTES.financeCenter,
    APP_ROUTES.peopleCenter,APP_ROUTES.administrationCenter].some(route=>route===location.pathname);
  // Opt in only already reviewed back-office workspaces. The parallel report
  // stack and operational POS/KDS/device screens must retain their own frame.
  const stableWorkspace = (fluidWorkspace || centerWorkspace) &&
    ![APP_ROUTES.reports, APP_ROUTES.reportView, APP_ROUTES.financialReports, APP_ROUTES.auditLog, APP_ROUTES.financeCenter, APP_ROUTES.orderHours, APP_ROUTES.consumptionReport, APP_ROUTES.monthReview, APP_ROUTES.periodDocuments]
      .some(route => location.pathname === route || location.pathname.startsWith(`${route}/`));
  // Motion is initially limited to the reviewed, ordinary register pilot.
  // No POS/KDS, sales entry, printing, reports or device settings.
  const registerMotion = stableWorkspace && [
    APP_ROUTES.products, APP_ROUTES.treasury, APP_ROUTES.journal,
    APP_ROUTES.users, APP_ROUTES.expenses, APP_ROUTES.categories, APP_ROUTES.warehouses,
    APP_ROUTES.customers, APP_ROUTES.suppliers,
    APP_ROUTES.inventoryBatches, APP_ROUTES.inventoryLedger, APP_ROUTES.stockCounts,
    APP_ROUTES.stockValuation, APP_ROUTES.stockBalances, APP_ROUTES.stockHealth,
    APP_ROUTES.pricing, APP_ROUTES.accounts,
    APP_ROUTES.purchases, APP_ROUTES.purchaseRequests, APP_ROUTES.rfqs, APP_ROUTES.receiving,
  ].some(route => route === location.pathname);
  const desktopSidebarHidden = desktopSidebarPreference ?? false;
  const [desktopWide, setDesktopWide] = useState(() => window.matchMedia('(min-width: 1024px)').matches);
  useEffect(() => {
    const breakpoint = window.matchMedia('(min-width: 1024px)');
    const sync = () => {
      setDesktopWide(breakpoint.matches);
      if (breakpoint.matches) setMobileOpen(false);
    };
    breakpoint.addEventListener('change', sync);
    sync();
    return () => breakpoint.removeEventListener('change', sync);
  }, []);
  useEffect(() => {
    if (!mobileOpen || desktopWide) return;
    mobileSidebarCloseButton.current?.focus({ preventScroll: true });
    const handleDrawerKeys = (event: KeyboardEvent) => {
      if (event.defaultPrevented || document.activeElement?.closest('[role="dialog"][aria-modal="true"]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        dismissMobileSidebar();
        return;
      }
      if (event.key !== 'Tab' || !mobileSidebarRef.current) return;
      const drawer = mobileSidebarRef.current;
      const focusable = [...drawer.querySelectorAll<HTMLElement>('a[href], button, input, select, textarea, summary, [tabindex]')]
        .filter(element => !element.matches(':disabled') && element.tabIndex >= 0
          && !element.closest('[inert], [aria-hidden="true"]') && element.getClientRects().length > 0);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!drawer.contains(document.activeElement) || (event.shiftKey && document.activeElement === first) || (!event.shiftKey && document.activeElement === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus({ preventScroll: true });
      }
    };
    document.addEventListener('keydown', handleDrawerKeys);
    return () => document.removeEventListener('keydown', handleDrawerKeys);
  }, [desktopWide, dismissMobileSidebar, mobileOpen]);
  const compactSidebar = desktopWide && desktopSidebarHidden;
  const [sectionOrder, setSectionOrder] = useState(() =>
    navigationSectionOrder(readSidebarPreference(`${preferenceKey}:order`, []), user?.role),
  );
  const [editingSidebar, setEditingSidebar] = useState(false);
  const [draggedSection, setDraggedSection] = useState<NavigationSection | null>(null);
  const [expandedSection, setExpandedSection] = useState<NavigationSection | null>(() => {
    const saved = readSidebarPreference(`${preferenceKey}:expanded-section`, undefined);
    if (saved === 'none') return null;
    const savedSection = NAVIGATION_SECTION_ORDER.find((section) => section === saved);
    if (savedSection) return savedSection;
    // Keep one previously open section when upgrading the old multi-open preference.
    const previous = readSidebarPreference(`${preferenceKey}:collapsed`, {}) as Partial<Record<NavigationSection, boolean>> | null;
    return sectionOrder.find((section) => section !== 'main' && previous?.[section] === false) ?? null;
  });
  const ar = lang === 'ar';
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const websiteBranchId = accountOpen && !branchScope.loading && can('website.edit') ? branchScope.actionBranchId : null;
  const { origin: websiteOrigin } = useBranchWebsitePublication(websiteBranchId);
  const { canAccessModule, canAccessPath, runtime } = useOrganizationModules();
  const isPosRoute = location.pathname === APP_ROUTES.pos || location.pathname.startsWith(`${APP_ROUTES.pos}/`);
  const isAdmin = isAdminRole(user?.role);
  const canViewFloorPlan = can('floor_plan.view') && canAccessPath(APP_ROUTES.floorPlan);
  const canOpenSettings = can('settings.manage') && canAccessPath(APP_ROUTES.settings);

  const showBackButton = location.pathname !== APP_ROUTES.dashboard;
  // Back-office data grids need the full workspace, not a 1600px cap.
  const fullWidthContent = true;

  const visibleItems = useMemo(() => {
    const order = new Map(runtime.navigation.order.map((id, index) => [id, index]));
    return MENU_ITEMS
      .filter((item) =>
        menuPermissionAllowed(item, can, user?.role === 'super_admin', isAdmin) &&
        !runtime.navigation.hidden.has(item.id) &&
        canAccessModule(moduleForPath(item.route)) &&
        canAccessPath(item.route),
      )
      .sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
  }, [can, user?.role, isAdmin, canAccessModule, canAccessPath, runtime]);
  const canOpenPos = visibleItems.some((item) => item.id === 'pos');
  const orderTrackingEnabled = canAccessModule('pos') && canAccessPath(APP_ROUTES.floorPlan) && !isPosRoute && (canViewFloorPlan || canOpenPos);
  const activeOrderCount = useActiveOrderCount(branchFilter || user?.branch_id || '', orderTrackingEnabled);
  const quickCreateActions = useMemo(() => [
    { id: 'pos-sale', to: APP_ROUTES.pos, ar: 'طلب / فاتورة بيع', en: 'New POS order', allowed: canOpenPos && can('pos.order.create'), icon: <ShoppingCart className="h-4 w-4" /> },
    { id: 'new-customer', to: `${APP_ROUTES.customers}?new=1`, ar: 'عميل جديد', en: 'New customer', allowed: can('customers.manage') && can('customers.view') && canAccessModule('customers') && canAccessPath(APP_ROUTES.customers), icon: <Users className="h-4 w-4" /> },
    { id: 'new-product', to: `${APP_ROUTES.products}?new=1`, ar: 'منتج جديد', en: 'New product', allowed: can('products.create') && can('products.view') && canAccessModule('catalog') && canAccessPath(APP_ROUTES.products), icon: <Package className="h-4 w-4" /> },
    { id: 'new-purchase', to: `${APP_ROUTES.purchases}?new=1`, ar: 'فاتورة شراء', en: 'New purchase invoice', allowed: can('purchases.view') && can('purchases.manage') && canAccessModule('purchases') && canAccessPath(APP_ROUTES.purchases), icon: <Truck className="h-4 w-4" /> },
    { id: 'new-expense', to: `${APP_ROUTES.expenses}?new=1`, ar: 'مصروف جديد', en: 'New expense', allowed: can('expenses.view') && can('expenses.manage') && canAccessModule('expenses') && canAccessPath(APP_ROUTES.expenses), icon: <Landmark className="h-4 w-4" /> },
    { id: 'new-collection', to: `${APP_ROUTES.payments}?new=1`, ar: 'تحصيل عميل', en: 'Collect customer payment', allowed: can('accounts.view') && can('sales.payment.receive') && canAccessModule('accounting') && canAccessPath(APP_ROUTES.payments), icon: <ArrowDown className="h-4 w-4" /> },
    { id: 'new-supplier-payment', to: `${APP_ROUTES.payments}?view=ap&new=1`, ar: 'سداد مورد', en: 'Pay supplier', allowed: can('accounts.view') && can('procurement.payment.create') && canAccessModule('accounting') && canAccessPath(APP_ROUTES.payments), icon: <ArrowUp className="h-4 w-4" /> },
    { id: 'stock-transfer', to: `${APP_ROUTES.transfers}?new=1`, ar: 'تحويل مخزون', en: 'New stock transfer', allowed: can('inventory.view') && can('inventory.transfer.create') && canAccessModule('inventory') && canAccessPath(APP_ROUTES.transfers), icon: <ArrowLeftRight className="h-4 w-4" /> },
    { id: 'stock-count', to: `${APP_ROUTES.stockCounts}?new=1`, ar: 'جرد مخزني', en: 'New stock count', allowed: can('inventory.view') && can('inventory.count.create') && canAccessModule('inventory') && canAccessPath(APP_ROUTES.stockCounts), icon: <ClipboardCheck className="h-4 w-4" /> },
  ].filter((entry) => entry.allowed), [can, canAccessModule, canAccessPath, canOpenPos]);

  useEffect(() => {
    if (!quickNewOpen) return;
    const handleOutside = (event: MouseEvent | TouchEvent) => {
      if (quickNewRef.current && !quickNewRef.current.contains(event.target as Node)) setQuickNewOpen(false);
    };
    const handleEsc = (event: KeyboardEvent) => { if (event.key === 'Escape') setQuickNewOpen(false); };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('touchstart', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('touchstart', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [quickNewOpen]);
  // Keep ACL/deep links and standalone audit flows; pure reports are workspace choices.
  const grouped = useMemo(() => organizeNavigation(visibleItems.some(item=>item.id==='reports')
    ? visibleItems.filter(item=>!['peak-hours','consumption-reports','financial-reports'].includes(item.id))
    : visibleItems), [visibleItems]);
  const workspace = workspaceSectionForPath(location.pathname);
  const sectionLinks = workspace && workspace.section.anchor !== APP_ROUTES.reports && !SECTION_NAV_EXCLUDED.has(workspace.route)
    ? workspace.section.links.flatMap(link => {
        const item = visibleItems.find(entry => entry.route === link.route);
        return item ? [{ ...link, item }] : [];
      })
    : [];
  const sectionTitle = workspace && SECTION_TITLES[workspace.section.anchor]?.[ar ? 0 : 1];

  // A brief, non-blocking entrance on reviewed routes only. No animation
  // waits, delayed navigation, remounts, or interference with inputs.
  const lastAnimatedPath = useRef(location.pathname);
  useEffect(() => {
    if (lastAnimatedPath.current === location.pathname) return;
    lastAnimatedPath.current = location.pathname;
    if (registerMotion || !usesFluidWorkspace(location.pathname) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const surface = mainContentRef.current?.querySelector('[data-testid="design-content-surface"]');
    const animation = surface?.animate?.([{ opacity: 0.94 }, { opacity: 1 }], {
      duration: 160, easing: 'ease-out',
    });
    return () => animation?.cancel();
  }, [location.pathname, registerMotion]);

  const activeSidebarItem = visibleItems
    .filter((item) => location.pathname === item.route || location.pathname.startsWith(`${item.route}/`))
    .reduce<(typeof visibleItems)[number] | undefined>((best, item) => !best || item.route.length > best.route.length ? item : best, undefined)
    ?? visibleItems.find((item) => item.route === workspace?.section.anchor);
  const activeMenuGroup = activeSidebarItem ? navigationSectionForItem(activeSidebarItem) : null;
  const fallbackTitle = activeSidebarItem && businessMenuLabel(
    runtime, activeSidebarItem.id, lang, activeSidebarItem.label?.[lang] ?? t(activeSidebarItem.labelKey),
  );

  const sidebarSectionLabels: Record<NavigationSection, readonly [string, string]> = {
    main: ['الرئيسية', 'Home'],
    sales: ['المبيعات', 'Sales'],
    orders: ['الطلبات', 'Orders'],
    catalog: ['الأصناف', 'Catalog'],
    production: ['الإنتاج', 'Production'],
    inventory: ['المخزون', 'Inventory'],
    procurement: ['المشتريات', 'Purchasing'],
    customers: ['العملاء', 'Customers'],
    finance: ['المالية', 'Finance'],
    reports: ['التقارير', 'Reports'],
    centers: ['الإدارة', 'Administration'],
    settings: ['الإعدادات', 'Settings'],
  };
  const sidebarSectionLabel = (section: NavigationSection) => sidebarSectionLabels[section][ar ? 0 : 1];

  useEffect(() => {
    if (activeMenuGroup && activeMenuGroup !== 'main') setExpandedSection(activeMenuGroup);
  }, [activeMenuGroup, location.pathname]);

  useEffect(() => {
    saveSidebarPreference(`${preferenceKey}:expanded-section`, expandedSection ?? 'none');
    if (desktopSidebarPreference !== null) saveSidebarPreference(`${preferenceKey}:hidden`, desktopSidebarPreference);
    saveSidebarPreference(`${preferenceKey}:order`, sectionOrder);
  }, [preferenceKey, expandedSection, desktopSidebarPreference, sectionOrder]);

  const visibleSections = sectionOrder.filter((section) => grouped[section]);

  function activateSidebarRoute(route: string) {
    prefetchAppRoute(route);
    if (mobileOpen && !desktopWide) {
      setMobileOpen(false);
      mainContentRef.current?.focus({ preventScroll: true });
    }
  }

  function moveSection(section: NavigationSection, target: NavigationSection) {
    if (section === target) return;
    setSectionOrder((current) => {
      const reordered = current.filter((entry) => entry !== section);
      reordered.splice(current.indexOf(target), 0, section);
      return reordered;
    });
  }

  function renderSidebarLink(item: MenuItemConfig, groupClosed: boolean) {
    const label = businessMenuLabel(runtime, item.id, ar ? 'ar' : 'en',
      item.label ? item.label[ar ? 'ar' : 'en'] : item.labelKey ? t(item.labelKey) : item.id);
    return (
      <Link
        data-testid={`nav-item-${item.id}`}
        key={item.id}
        to={item.route}
        onPointerEnter={(event) => { if (event.pointerType === 'mouse') prefetchAppRoute(item.route); }}
        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) prefetchAppRoute(item.route); }}
        onClick={() => activateSidebarRoute(item.route)}
        tabIndex={groupClosed ? -1 : undefined}
        aria-current={activeSidebarItem?.id === item.id ? 'page' : undefined}
        title={label}
        className={`premier-sidebar-page-link group flex min-h-11 items-center rounded-xl px-3 text-sm transition-colors ${activeSidebarItem?.id === item.id ? 'bg-ui-primary font-semibold text-ui-primary-fg shadow-ui-sm' : 'font-medium text-ui-text hover:bg-ui-page-alt'}`}
      >
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {item.id === 'active-orders' && activeOrderCount > 0 && (
          <span data-testid="sidebar-active-order-count" className="ms-1 shrink-0 rounded-full bg-ui-danger px-1.5 py-0.5 text-[10px] font-bold text-ui-danger-fg"
            aria-label={ar ? `${activeOrderCount} طلب نشط` : `${activeOrderCount} active orders`}>{activeOrderCount}</span>
        )}
      </Link>
    );
  }


  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="premier-backoffice premier-clivo-workspace min-h-screen bg-ui-page text-ui-text overflow-x-clip" data-testid="app-shell" data-premier-fluid-workspace={fluidWorkspace ? "true" : undefined} data-premier-center-workspace={centerWorkspace ? "true" : undefined} data-premier-stable-controls={stableWorkspace ? "true" : undefined} data-premier-catalog-supply={stableWorkspace && isCatalogSupplyWorkspace(location.pathname) ? "true" : undefined} data-premier-finance-register={stableWorkspace && isFinanceRegisterWorkspace(location.pathname) ? "true" : undefined} data-premier-admin-register={stableWorkspace && isAdminRegisterWorkspace(location.pathname) ? "true" : undefined} data-premier-config-navigation={isConfigNavigationWorkspace(location.pathname) ? "true" : undefined} data-premier-single-row-tools={stableWorkspace && [APP_ROUTES.products, APP_ROUTES.treasury, APP_ROUTES.journal, APP_ROUTES.users, APP_ROUTES.expenses, APP_ROUTES.categories, APP_ROUTES.warehouses, APP_ROUTES.customers, APP_ROUTES.suppliers, APP_ROUTES.inventoryBatches, APP_ROUTES.inventoryLedger, APP_ROUTES.stockCounts, APP_ROUTES.stockValuation, APP_ROUTES.stockBalances, APP_ROUTES.stockHealth, APP_ROUTES.pricing, APP_ROUTES.accounts, APP_ROUTES.purchases, APP_ROUTES.purchaseRequests, APP_ROUTES.rfqs, APP_ROUTES.receiving].some(route => route === location.pathname) ? "true" : undefined} data-premier-register-motion={registerMotion ? "true" : undefined} data-premier-reviewed-register={stableWorkspace && (isCatalogSupplyWorkspace(location.pathname) || isFinanceRegisterWorkspace(location.pathname) || isAdminRegisterWorkspace(location.pathname)) ? "true" : undefined} data-mobile-sidebar-open={mobileOpen ? true : undefined}>
      <header
        data-testid="app-header"
        className="premier-workspace-header fixed top-2.5 inset-x-2 sm:inset-x-4 lg:inset-x-5 z-[60] flex h-[68px] min-w-0 items-center justify-between gap-1.5 sm:gap-2 xl:gap-4 rounded-[26px] lg:rounded-full border border-ui-border px-2.5 shadow-ui sm:px-5"
      >
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2" data-testid="app-header-navigation">
          <button data-testid="sidebar-open" ref={mobileSidebarOpenButton} type="button" onClick={() => setMobileOpen(true)} aria-expanded={mobileOpen} aria-controls="premier-sidebar-navigation" className="shrink-0 rounded-full border border-ui-border bg-ui-page-alt p-2 text-ui-text hover:border-ui-border-strong lg:hidden" aria-label={ar ? 'فتح القائمة' : 'Open sidebar'}>
            <Menu className="h-5 w-5" />
          </button>
          <Link to={APP_ROUTES.dashboard} className="flex shrink-0 items-center pe-1" aria-label="Premier" data-testid="premier-header-logo">
            <span className="lg:hidden"><Logo variant="mark" size={28} tone="navy" showTagline={false} /></span>
            <span className="hidden lg:inline-flex"><Logo variant="horizontal" size={32} tone="navy" showTagline={false} /></span>
          </Link>
          {showBackButton ? (
            <button
              data-testid="header-back-button"
              type="button"
              onClick={() => {
                if (window.history.length > 1) navigate(-1);
                else navigate(APP_ROUTES.dashboard);
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-ui-border bg-ui-page-alt text-xs font-semibold text-ui-text transition hover:border-ui-border-strong hover:bg-ui-surface-raised active:scale-95"
              aria-label={ar ? 'رجوع' : 'Back'}
              title={ar ? 'رجوع' : 'Back'}
            >
              {ar ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
              <span className="sr-only">{ar ? 'رجوع' : 'Back'}</span>
            </button>
          ) : <span aria-hidden="true" className="hidden h-9 w-9 shrink-0 md:block" />}
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-1.5" data-testid="contextual-header-controls">
          <div className="min-w-0 flex-1">
            <div ref={setTitleTarget} className="workspace-title-target empty:hidden" />
            {fallbackTitle && <h1 title={fallbackTitle} className="workspace-title-fallback workspace-heading">{fallbackTitle}</h1>}
          </div>
        </div>

        <div className="relative flex shrink-0 items-center justify-end gap-1 sm:gap-1.5" data-testid="app-header-utilities">
          <Link to={APP_ROUTES.assistantChat} data-testid="header-customer-service" aria-label={ar?'خدمة العملاء':'Customer service'} title={ar?'خدمة العملاء':'Customer service'} className="flex h-9 w-9 xl:w-auto xl:px-3 shrink-0 items-center justify-center gap-1 rounded-full border border-ui-border bg-ui-primary-soft text-ui-primary text-xs font-semibold"><HelpCircle className="h-4 w-4"/><span className="hidden xl:inline">{ar?'خدمة العملاء':'Customer service'}</span></Link>
          <CommandPaletteTrigger />
          <div className="hidden shrink-0 2xl:flex"><OfflineStatusIndicator /></div>
          <ApprovalInbox ar={ar} />
          {canViewFloorPlan && (
            <button data-testid="active-orders-button" type="button" onPointerEnter={(event) => { if (event.pointerType === 'mouse') prefetchAppRoute(APP_ROUTES.floorPlan); }} onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) prefetchAppRoute(APP_ROUTES.floorPlan); }} onClick={() => { prefetchAppRoute(APP_ROUTES.floorPlan); navigate(APP_ROUTES.floorPlan); }} className="relative hidden h-9 w-9 items-center justify-center rounded-full border border-ui-border bg-ui-page-alt text-ui-muted transition-colors hover:border-ui-border-strong hover:text-ui-text sm:flex" aria-label={ar ? 'الطلبات النشطة' : 'Active orders'}>
              <Activity className="h-4 w-4" />
              {activeOrderCount > 0 && <span data-testid="active-orders-count" className="absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-ui-danger px-1 text-[9px] font-bold text-ui-danger-fg">{activeOrderCount}</span>}
            </button>
          )}
          {quickCreateActions.length > 0 && (
            <div ref={quickNewRef} className="relative hidden lg:block">
              <button
                type="button"
                data-testid="header-quick-new"
                aria-expanded={quickNewOpen}
                onClick={() => setQuickNewOpen((open) => !open)}
                className="flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-ui-primary px-3.5 text-xs font-semibold text-ui-primary-fg shadow-ui-sm transition hover:bg-ui-primary-hover active:scale-95"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{ar ? 'جديد' : 'New'}</span>
              </button>
              {quickNewOpen && (
                <div className="premier-refresh-pop-enter absolute end-0 top-full z-[80] mt-2 w-60 overflow-hidden rounded-[22px] border border-ui-border bg-ui-surface p-1.5 shadow-ui-xl">
                  <p className="px-3 py-1.5 text-[11px] font-bold text-ui-subtle">{ar ? 'إنشاء سريع' : 'Quick create'}</p>
                  {quickCreateActions.map((action) => (
                    <button
                      key={action.id}
                      type="button"
                      onClick={() => {
                        setQuickNewOpen(false);
                        navigate(action.to);
                      }}
                      className="flex w-full items-center gap-2.5 rounded-[14px] px-3 py-2 text-start text-[13px] font-semibold text-ui-text transition hover:bg-ui-page-alt hover:text-ui-primary"
                    >
                      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-ui-primary-soft text-ui-primary">{action.icon}</span>
                      <span className="truncate">{ar ? action.ar : action.en}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <button
            data-testid="user-menu-button"
            type="button"
            onClick={() => setAccountOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={accountOpen}
            aria-label={ar ? 'قائمة الحساب' : 'Account menu'}
            className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full border border-ui-border bg-ui-primary-soft text-xs font-bold text-ui-primary transition hover:border-ui-border-strong lg:flex"
          >
            {(user?.full_name || user?.email || 'A').slice(0, 2).toUpperCase()}
          </button>
        </div>
      </header>

      <aside
        ref={mobileSidebarRef}
        data-testid="app-sidebar"
        data-desktop-collapsed={compactSidebar}
        aria-label={ar ? 'القائمة الجانبية' : 'Sidebar'}
        className={`premier-unified-sidebar fixed top-0 bottom-0 start-0 z-50 flex w-[272px] flex-col gap-2.5 bg-ui-page p-3 text-ui-text lg:visible lg:top-[88px] lg:bottom-4 lg:start-4 lg:translate-x-0 lg:bg-transparent lg:p-0 ${mobileOpen ? 'visible translate-x-0' : ar ? 'invisible translate-x-full' : 'invisible -translate-x-full'} ${compactSidebar ? 'lg:w-[72px]' : 'lg:w-[252px]'}`}
      >
        <div className="flex items-center justify-between rounded-[20px] border border-ui-border bg-ui-surface px-4 py-3 shadow-ui lg:hidden">
          <span className="font-bold">{ar ? 'القائمة' : 'Menu'}</span>
          <button data-testid="sidebar-close" ref={mobileSidebarCloseButton} type="button" onClick={dismissMobileSidebar} className="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full p-1.5 text-ui-muted hover:bg-ui-page-alt" aria-label={ar ? 'إغلاق القائمة' : 'Close sidebar'}><X className="h-5 w-5" /></button>
        </div>

        <nav id="premier-sidebar-navigation" data-testid="app-navigation" aria-label={ar ? 'أقسام النظام' : 'Workspace sections'} className="premier-motion-navigation min-h-0 flex-1 overflow-y-auto rounded-[22px] border border-ui-border bg-ui-surface p-2.5 shadow-ui">
          <details data-testid="mobile-sidebar-controls" className="group mb-2 rounded-2xl border border-ui-border bg-ui-page-alt lg:hidden">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 text-sm font-semibold text-ui-text [&::-webkit-details-marker]:hidden">
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-ui-primary-soft text-xs text-ui-primary">
                {(user?.full_name || user?.email || 'A').slice(0, 2).toUpperCase()}
              </span>
              <span className="flex-1">{ar ? 'الحساب والفروع' : 'Account & branches'}</span>
              <ChevronDown aria-hidden="true" className="h-4 w-4 shrink-0 text-ui-muted group-open:rotate-180" />
            </summary>
            <div className="grid gap-3 border-t border-ui-border p-3">
              <BranchScopeSelector mobile />
              <div className="flex flex-wrap items-center gap-2" data-testid="mobile-connection-status">
                <OfflineStatusIndicator />
              </div>
              <button data-testid="mobile-open-account" type="button" onClick={() => { accountOpenedFromDrawer.current = true; setMobileOpen(false); setAccountOpen(true); }}
                className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg border border-ui-border bg-ui-surface px-3 py-2 text-start text-xs font-semibold text-ui-text">
                <span>{ar ? 'قائمة الحساب الكاملة' : 'Full account menu'}</span><ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
              </button>
              <button data-testid="mobile-open-help" type="button" onClick={() => { helpOpenedFromDrawer.current = true; setMobileOpen(false); setHelpOpen(true); }}
                className="flex min-h-10 items-center gap-2 rounded-lg border border-ui-border bg-ui-surface px-3 py-2 text-start text-xs font-semibold text-ui-text">
                <HelpCircle className="h-4 w-4" aria-hidden="true" />{ar ? 'الاختصارات والمساعدة' : 'Help & keys'}
              </button>

              <div className="grid grid-cols-3 gap-2">
                <button
                  data-testid="mobile-language-toggle"
                  type="button"
                  onClick={() => setLang(ar ? 'en' : 'ar')}
                  className="flex min-h-10 items-center justify-center gap-1.5 rounded-full border border-ui-border bg-ui-surface text-xs font-semibold text-ui-muted"
                >
                  <Globe className="h-4 w-4" />
                  <span>{ar ? 'EN' : 'AR'}</span>
                </button>
                <button
                  data-testid="mobile-theme-toggle"
                  type="button"
                  onClick={toggleTheme}
                  className="flex min-h-10 items-center justify-center gap-1.5 rounded-full border border-ui-border bg-ui-surface text-xs font-semibold text-ui-muted"
                >
                  {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
                  <span>{ar ? 'المظهر' : 'Theme'}</span>
                </button>
                <button
                  data-testid="mobile-sign-out"
                  type="button"
                  onClick={signOut}
                  className="flex min-h-10 items-center justify-center gap-1.5 rounded-full border border-ui-danger/30 bg-ui-danger-soft text-xs font-semibold text-ui-danger"
                >
                  <LogOut className="h-4 w-4" />
                  <span>{ar ? 'خروج' : 'Exit'}</span>
                </button>
              </div>

              {quickCreateActions.length > 0 && <details data-testid="mobile-quick-new" className="rounded-lg border border-ui-border bg-ui-surface">
                <summary className="flex min-h-10 cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-xs font-bold text-ui-primary">
                  <Plus className="h-4 w-4" aria-hidden="true" />{ar ? 'إنشاء سريع' : 'Quick create'}
                </summary>
                <div className="border-t border-ui-border p-1">
                  {quickCreateActions.map(action => <button key={action.id} type="button"
                    onClick={() => { setMobileOpen(false); navigate(action.to); }}
                    className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-2 text-start text-xs font-semibold text-ui-text hover:bg-ui-page-alt">
                    {action.icon}<span className="min-w-0 flex-1 break-words">{ar ? action.ar : action.en}</span>
                  </button>)}
                </div>
              </details>}
              <button type="button" onClick={() => {setMobileOpen(false); navigate(APP_ROUTES.aiConnections);}}
                className="flex min-h-10 items-center justify-center gap-2 rounded-full bg-ui-primary-soft px-3 text-xs font-bold text-ui-primary">
                <Settings className="h-4 w-4" />{ar ? 'ربط الذكاء الاصطناعي' : 'Connect AI'}
              </button>
              {canOpenSettings && !visibleItems.some(item => item.route === APP_ROUTES.settings) && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileOpen(false);
                    navigate(APP_ROUTES.settings);
                  }}
                  className="flex min-h-10 items-center justify-center gap-2 rounded-full bg-ui-primary-soft px-3 text-xs font-bold text-ui-primary"
                >
                  <Settings className="h-4 w-4" />
                  {ar ? 'إعدادات الحساب والنظام' : 'Account & system settings'}
                </button>
              )}
            </div>
          </details>

          {user && visibleSections.length > 1 && !compactSidebar && (
            <div className="mb-2 flex items-center justify-between gap-1 px-2 text-[11px]">
              <button
                type="button"
                aria-pressed={editingSidebar}
                onClick={() => setEditingSidebar((editing) => !editing)}
                className="rounded-full px-2.5 py-1 font-semibold text-ui-muted hover:bg-ui-page-alt hover:text-ui-text"
              >
                {editingSidebar ? (ar ? 'تم' : 'Done') : (ar ? 'ترتيب الأقسام' : 'Reorder')}
              </button>
              {editingSidebar && (
                <button type="button" className="rounded-full px-2.5 py-1 text-ui-muted hover:bg-ui-page-alt" onClick={() => setSectionOrder([...NAVIGATION_SECTION_ORDER])}>
                  {ar ? 'استعادة' : 'Reset'}
                </button>
              )}
            </div>
          )}

          {visibleSections.map((group, index) => {
            const items = grouped[group] ?? [];
            const SectionIcon = SIDEBAR_ICONS[group];
            if (editingSidebar && !compactSidebar) {
              const label = sidebarSectionLabel(group);
              const previous = visibleSections[index - 1];
              const next = visibleSections[index + 1];
              return (
                <section
                  key={group}
                  data-testid={`nav-group-${group}`}
                  className="mb-1 flex min-h-11 items-center gap-1 rounded-[14px] border border-ui-border px-2 text-sm"
                  onDragOver={(event) => { if (draggedSection) event.preventDefault(); }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (draggedSection) moveSection(draggedSection, group);
                    setDraggedSection(null);
                  }}
                >
                  <span
                    draggable
                    className="cursor-grab touch-none p-1.5 active:cursor-grabbing"
                    aria-hidden="true"
                    onDragStart={(event) => {
                      event.dataTransfer.effectAllowed = 'move';
                      event.dataTransfer.setData('text/plain', group);
                      setDraggedSection(group);
                    }}
                    onDragEnd={() => setDraggedSection(null)}
                  ><GripVertical className="h-4 w-4" /></span>
                  <span className="flex-1 truncate">{label}</span>
                  <button type="button" disabled={!previous} onClick={() => moveSection(group, previous)} aria-label={ar ? `رفع ${label}` : `Move ${label} up`} className="p-1.5 hover:bg-ui-page-alt disabled:opacity-30">
                    <ArrowUp className="h-4 w-4" />
                  </button>
                  <button type="button" disabled={!next} onClick={() => moveSection(group, next)} aria-label={ar ? `خفض ${label}` : `Move ${label} down`} className="p-1.5 hover:bg-ui-page-alt disabled:opacity-30">
                    <ArrowDown className="h-4 w-4" />
                  </button>
                </section>
              );
            }
            if (items.length === 1 && group === 'main') {
              const item = items[0];
              const label = businessMenuLabel(runtime, item.id, lang, item.label?.[lang] ?? t(item.labelKey));
              return (
                <section key={group} data-testid={`nav-group-${group}`} className="mb-1">
                  <NavLink
                    to={item.route}
                    data-testid={`nav-item-${item.id}`}
                    aria-label={label}
                    title={compactSidebar ? label : undefined}
                    onPointerEnter={(event) => { if (event.pointerType === 'mouse') prefetchAppRoute(item.route); }}
                    onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) prefetchAppRoute(item.route); }}
                    onClick={() => activateSidebarRoute(item.route)}
                    className={({ isActive }) => `group flex min-h-11 items-center gap-3 rounded-[14px] px-3.5 text-sm transition-all ${isActive ? 'bg-ui-primary font-semibold text-ui-primary-fg shadow-ui-sm' : 'font-medium text-ui-text hover:bg-ui-page-alt'}`}
                  >
                    <SectionIcon aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
                    <span className="premier-sidebar-label flex-1 truncate">{label}</span>
                  </NavLink>
                </section>
              );
            }
            const groupClosed = compactSidebar || expandedSection !== group;
            const label = sidebarSectionLabel(group);
            return (
              <section key={group} data-testid={`nav-group-${group}`} className="mb-1">
                <button
                  data-testid={`nav-group-toggle-${group}`}
                  type="button"
                  onClick={() => {
                    if (compactSidebar) {
                      setDesktopSidebarHidden(false);
                      setExpandedSection(group);
                      return;
                    }
                    setExpandedSection((current) => current === group ? null : group);
                  }}
                  aria-label={label}
                  title={compactSidebar ? label : undefined}
                  data-active-group={activeMenuGroup === group ? '' : undefined}
                  aria-expanded={!groupClosed}
                  aria-controls={`nav-group-items-${group}`}
                  className="premier-sidebar-group-toggle flex min-h-11 w-full items-center justify-between rounded-[14px] px-3.5 py-2 text-sm font-semibold text-ui-text transition hover:bg-ui-page-alt"
                >
                  <span className="flex min-w-0 items-center gap-3 text-start">
                    <SectionIcon aria-hidden="true" className="h-[18px] w-[18px] shrink-0" />
                    <span className="premier-sidebar-label truncate">{label}</span>
                  </span>
                  <ChevronDown aria-hidden="true" className={`premier-sidebar-label h-4 w-4 shrink-0 text-ui-muted transition-transform duration-150 ${groupClosed ? '' : 'rotate-180'}`} />
                </button>
                <div
                  id={`nav-group-items-${group}`}
                  data-testid={`nav-group-panel-${group}`}
                  aria-hidden={groupClosed}
                  ref={(node) => { node?.toggleAttribute("inert", groupClosed); }}
                  className={`premier-motion-nav-panel ${groupClosed ? 'premier-motion-nav-panel--closed' : ''}`}
                >
                  <div className="premier-motion-nav-panel-inner">
                    <div className="mb-2 ms-5 mt-1 space-y-0.5 border-s border-ui-border ps-2">
                    {items.map((item) => renderSidebarLink(item, groupClosed))}
                    </div>
                  </div>
                </div>
              </section>
            );
          })}
          {customerSupport.available && <button type="button" data-testid="sidebar-customer-support"
            onClick={() => { dismissMobileSidebar(); customerSupport.show(); }}
            aria-label={ar ? 'خدمة العملاء' : 'Customer support'} title={ar ? 'خدمة العملاء' : 'Customer support'}
            className="flex min-h-11 w-full items-center gap-3 rounded-[14px] px-3.5 py-2 text-sm font-semibold text-ui-text hover:bg-ui-page-alt">
            <Headphones className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
            <span className="premier-sidebar-label">{ar ? 'خدمة العملاء' : 'Customer support'}</span>
          </button>}
        </nav>

        <div className="premier-sidebar-footer hidden flex-col gap-1 rounded-[22px] border border-ui-border p-2 lg:flex">
          <button
            type="button"
            onClick={() => setHelpOpen(true)}
            aria-label={ar ? 'الاختصارات والمساعدة' : 'Help & keys'}
            title={ar ? 'الاختصارات والمساعدة' : 'Help & keys'}
            className="flex h-10 w-full items-center gap-3 rounded-[14px] px-3 text-[13px] font-medium text-ui-muted transition hover:bg-ui-page-alt hover:text-ui-text"
          >
            <HelpCircle className="h-4 w-4 shrink-0" />
            <span className="premier-sidebar-label">{ar ? 'الاختصارات والمساعدة' : 'Help & keys'}</span>
          </button>
          <button
            data-testid="desktop-sidebar-toggle"
            type="button"
            onClick={() => {
              setEditingSidebar(false);
              setDesktopSidebarHidden(!compactSidebar);
            }}
            aria-controls="premier-sidebar-navigation"
            aria-expanded={!compactSidebar}
            className="flex h-10 w-full items-center gap-3 rounded-[14px] px-3 text-[13px] font-medium text-ui-muted transition hover:bg-ui-page-alt hover:text-ui-text"
            aria-label={compactSidebar ? (ar ? 'توسيع القائمة الجانبية' : 'Expand sidebar') : (ar ? 'تصغير القائمة الجانبية' : 'Collapse sidebar')}
            title={compactSidebar ? (ar ? 'توسيع القائمة الجانبية' : 'Expand sidebar') : (ar ? 'تصغير القائمة الجانبية' : 'Collapse sidebar')}
          >
            {compactSidebar !== ar ? <ArrowRight className="h-4 w-4 shrink-0" /> : <ArrowLeft className="h-4 w-4 shrink-0" />}
            <span className="premier-sidebar-label">{compactSidebar ? (ar ? 'توسيع القائمة' : 'Expand') : (ar ? 'طي القائمة' : 'Collapse')}</span>
          </button>
        </div>
      </aside>

      {mobileOpen && <button data-testid="mobile-sidebar-backdrop" type="button" tabIndex={-1} className="fixed inset-0 z-40 bg-ui-text/35 lg:hidden" onClick={dismissMobileSidebar} aria-label={ar ? 'إغلاق' : 'Close'} />}

      <div data-testid="app-content-shell" className={`min-h-screen transition-[margin] duration-200 ${desktopSidebarHidden ? 'lg:ms-[96px]' : 'lg:ms-[276px]'}`}>
        <ReturnContextBanner />
        {branchScope.isAggregate && (
          <div data-testid="aggregate-branch-action-banner" className="mx-3 mt-5 rounded-[20px] border border-ui-warning/30 bg-ui-warning-soft/60 px-4 py-2.5 sm:mx-5 lg:mx-6">
            <div className="mx-auto flex max-w-[1600px] flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="text-xs font-black text-ui-text">
                  {ar
                    ? `عرض مجمع لـ ${branchScope.selectedBranchIds.length} فروع`
                    : `Combined view for ${branchScope.selectedBranchIds.length} branches`}
                </p>
                <p className="text-[11px] font-semibold text-ui-muted">
                  {ar
                    ? 'حدد فرع الإجراء قبل الإنشاء أو التعديل أو الحذف. العرض يبقى مجمعًا للفروع المحددة.'
                    : 'Choose the action branch before create, edit, or delete. The view remains combined for selected branches.'}
                </p>
              </div>
              <label className="flex shrink-0 items-center gap-2">
                <span className="text-[11px] font-black text-ui-warning">{ar ? 'فرع الإجراء' : 'Action branch'}</span>
                <select
                  data-testid="aggregate-action-branch-select"
                  value={branchScope.actionBranchId || ''}
                  onChange={(event) => branchScope.setActionBranchId(event.target.value)}
                  className="min-h-9 min-w-[180px] rounded-full border border-ui-warning/40 bg-ui-surface px-3.5 text-xs font-bold text-ui-text outline-none focus:border-ui-primary"
                >
                  {branchScope.organizationBranches
                    .filter((branch) => branchScope.selectedBranchSet.has(branch.id))
                    .map((branch) => (
                      <option key={branch.id} value={branch.id}>
                        {lang === 'ar' ? branch.name : branch.name_en || branch.name}
                      </option>
                    ))}
                </select>
              </label>
            </div>
          </div>
        )}
        <main ref={mainContentRef} tabIndex={-1} data-testid="app-main" className="min-h-[calc(100vh-78px)] bg-transparent px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2 sm:px-4 lg:px-5">
          <div
            data-testid="design-content-surface"
            className={`w-full min-w-0 space-y-3 ${fullWidthContent ? 'max-w-none' : 'mx-auto max-w-[1600px]'}`}
          >
            <div className="premier-page-tools" data-testid="page-top-controls" role="group" aria-label={ar ? 'أدوات الصفحة' : 'Page tools'}>
              {!branchScope.loading && branchScope.organizationBranches.length > 0 && (
                <div data-testid="page-branch-wrapper" className="min-w-0 max-w-full"><BranchScopeSelector compact /></div>
              )}
              <div ref={setPrimaryActionTarget} data-testid="workspace-primary-target" className="shrink-0 empty:hidden" />
              <div ref={setToolbarTarget} data-testid="workspace-actions" className="workspace-inline-actions empty:hidden" />
              <WorkspaceDisclosure className="header-disclosure workspace-filter-disclosure" testId="workspace-filters" align="start" closeKey={location.key}
                label={<><SlidersHorizontal size={15} aria-hidden="true" /><span className="sr-only xl:not-sr-only">{ar ? 'فلاتر متقدمة' : 'Advanced filters'}</span></>}>
                <div ref={setFilterTarget} data-testid="workspace-filter-target" className="space-y-3" />
              </WorkspaceDisclosure>
            </div>
            {sectionTitle && sectionLinks.length > 1 && (
              <nav className="premier-section-navigation print:hidden" data-testid="workspace-section-navigation" aria-label={sectionTitle}>
                <div className="premier-section-title">{sectionTitle}</div>
                <WorkspaceScrollRow className="premier-section-links" activePath={location.pathname}>
                  {sectionLinks.map(({ route, label, item }) => (
                    <Link key={route} to={route} data-testid={`workspace-section-${item.id}`}
                      aria-current={route === workspace?.route ? 'page' : undefined}
                      onPointerEnter={event => { if (event.pointerType === 'mouse') prefetchAppRoute(route); }}
                      className="premier-section-link">
                      {businessMenuLabel(runtime, item.id, lang, label[ar ? 0 : 1])}
                    </Link>
                  ))}
                </WorkspaceScrollRow>
              </nav>
            )}
            <WorkspaceToolbarTarget.Provider value={toolbarTarget}>
              <WorkspaceFilterTarget.Provider value={filterTarget}>
                <WorkspaceTitleTarget.Provider value={titleTarget}>
                  <WorkspacePrimaryActionTarget.Provider value={primaryActionTarget}>{children}</WorkspacePrimaryActionTarget.Provider>
                </WorkspaceTitleTarget.Provider>
              </WorkspaceFilterTarget.Provider>
            </WorkspaceToolbarTarget.Provider>
          </div>
        </main>
      </div>

      <CommandPalette />
      <Modal open={accountOpen} onClose={closeAccount} title={ar ? 'الحساب' : 'Account'} size="sm" manageFocus>
        <p className="mb-3 truncate font-semibold text-ui-text">{user?.full_name || user?.email}</p>
        <div className="grid gap-2">
          {canOpenSettings && <Link to={APP_ROUTES.settings} onClick={closeAccount}
            className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm hover:bg-ui-page-alt">
            <Settings className="h-4 w-4" />{ar ? 'الإعدادات' : 'Settings'}
          </Link>}
          <Link to={APP_ROUTES.aiConnections} onClick={closeAccount}
            className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm hover:bg-ui-page-alt">
            <Settings className="h-4 w-4" />{ar ? 'ربط الذكاء الاصطناعي' : 'Connect AI'}
          </Link>
          {websiteBranchId && websiteOrigin &&
            <Link to={`/website-contact/${websiteBranchId}`} onClick={closeAccount}
              className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm hover:bg-ui-page-alt">
              <Globe className="h-4 w-4" />{ar ? 'تعديل موقع الفرع' : 'Edit branch website'}
            </Link>}
          <button data-testid="language-toggle" type="button" onClick={() => setLang(ar ? 'en' : 'ar')}
            className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm hover:bg-ui-page-alt">
            <Globe className="h-4 w-4" />{ar ? 'اللغة: English' : 'Language: العربية'}
          </button>
          <button data-testid="theme-toggle" type="button" onClick={toggleTheme}
            className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm hover:bg-ui-page-alt">
            {theme === 'light' ? <Moon className="h-4 w-4" /> : <Sun className="h-4 w-4" />}
            {theme === 'light' ? (ar ? 'الوضع الليلي' : 'Dark mode') : (ar ? 'الوضع النهاري' : 'Light mode')}
          </button>
          <button data-testid="save-appearance-language" type="button" onClick={() => {
            try {
              saveThemePreference();
              lockLanguagePreference();
              show(ar ? 'تم حفظ المظهر واللغة على هذا المتصفح.' : 'Appearance and language saved in this browser.', 'success');
              closeAccount();
            } catch {
              show(ar ? 'تعذّر حفظ التفضيلات على هذا المتصفح.' : 'This browser could not save your preferences.', 'error');
            }
          }} className="rounded-lg bg-ui-primary px-3 py-2 text-sm font-bold text-ui-primary-fg hover:bg-ui-primary-hover">
            {ar ? 'حفظ المظهر واللغة' : 'Save appearance and language'}
          </button>
          <button data-testid="sign-out-button" type="button" onClick={signOut}
            className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm text-ui-danger hover:bg-ui-danger-soft">
            <LogOut className="h-4 w-4" />{ar ? 'تسجيل الخروج' : 'Sign out'}
          </button>
        </div>
      </Modal>
      <Modal open={helpOpen} onClose={closeHelp} title={ar ? 'اختصارات لوحة المفاتيح والمساعدة' : 'Keyboard shortcuts & help'} size="sm" manageFocus>
        <div className="space-y-3 text-sm">
          <div className="flex items-center justify-between rounded-[16px] border border-ui-border bg-ui-page-alt px-4 py-3">
            <span className="flex items-center gap-2 font-semibold text-ui-text"><Keyboard className="h-4 w-4 text-ui-primary" />{ar ? 'البحث السريع والأوامر' : 'Quick search & command palette'}</span>
            <kbd className="rounded-full border border-ui-border bg-ui-surface px-2.5 py-0.5 text-xs font-bold text-ui-muted">Ctrl / ⌘ + K</kbd>
          </div>
          <div className="flex items-center justify-between rounded-[16px] border border-ui-border bg-ui-page-alt px-4 py-3">
            <span className="font-semibold text-ui-text">{ar ? 'إغلاق النوافذ المنبثقة' : 'Close open modal or drawer'}</span>
            <kbd className="rounded-full border border-ui-border bg-ui-surface px-2.5 py-0.5 text-xs font-bold text-ui-muted">Esc</kbd>
          </div>
          {canOpenSettings && (
            <button
              type="button"
              onClick={() => { closeHelp(); navigate(APP_ROUTES.settings); }}
              className="flex w-full items-center justify-between rounded-[16px] border border-ui-border bg-ui-surface px-4 py-3 font-semibold text-ui-text transition hover:border-ui-primary/40 hover:bg-ui-page-alt"
            >
              <span>{ar ? 'إعدادات المظهر والفرع' : 'Appearance & branch settings'}</span>
              <span className="text-ui-primary">→</span>
            </button>
          )}
        </div>
      </Modal>
    </div>
  );
}

