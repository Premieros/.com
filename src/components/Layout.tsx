import './premierWorkspaceClivo.css';
import { WorkspaceNavigationTabs } from './WorkspaceNavigationTabs';
import { WorkspaceDisclosure, WorkspaceFilterTarget, WorkspacePrimaryActionTarget, WorkspaceTitleTarget, WorkspaceToolbarTarget } from './WorkspaceToolbar';
import { useBranchWebsitePublication } from '@/features/qr/useBranchWebsitePublication';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
  Activity, ArrowDown, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, BarChart3, Boxes,
  ChevronDown, ClipboardCheck, Globe, GripVertical, HelpCircle, Keyboard, Landmark, Layers,
  LayoutDashboard, LayoutGrid, LogOut, Menu, Moon, Package, Plus, Settings, ShieldCheck,
  ShoppingBag, ShoppingCart, SlidersHorizontal, Sun, Tags, Truck, Users, X,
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
import { MENU_GROUPS, MENU_ITEMS, SIDEBAR_SECTION_ORDER, sidebarSectionForItem, type SidebarSection } from '@/core/navigation/menu.config';
import { CommandPalette, CommandPaletteTrigger } from './CommandPalette';
import { Modal } from './Modal';
import { useToast } from './Toast';
import { OfflineStatusIndicator } from './OfflineStatusIndicator';
import { ReturnContextBanner } from '@/core/guard/ReturnContextBanner';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { businessGroupLabel, businessMenuLabel } from '@/core/organizations/businessRuntime';
import { moduleForPath } from '@/core/modules/module.config';
import { useBranchScope } from '@/lib/branchScope';

const SIDEBAR_ICONS = {
  main: LayoutDashboard,
  orders: ShoppingCart,
  delivery: Truck,
  catalog: Tags,
  inventory: Boxes,
  procurement: ShoppingBag,
  customers: Users,
  finance: Landmark,
  reports: BarChart3,
  centers: Settings,
  marketplace: LayoutGrid,
  admin: ShieldCheck,
} satisfies Record<SidebarSection, typeof LayoutDashboard>;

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
  const can = useCan();
  const location = useLocation();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);
  const mobileSidebarOpenButton = useRef<HTMLButtonElement>(null);
  const mobileSidebarCloseButton = useRef<HTMLButtonElement>(null);
  const mainContentRef = useRef<HTMLElement>(null);
  const dismissMobileSidebar = useCallback(() => {
    setMobileOpen(false);
    mobileSidebarOpenButton.current?.focus({ preventScroll: true });
  }, []);
  const [quickNewOpen, setQuickNewOpen] = useState(false);
  const { show } = useToast();
  const [accountOpen, setAccountOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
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
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      dismissMobileSidebar();
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [desktopWide, dismissMobileSidebar, mobileOpen]);
  const compactSidebar = desktopWide && desktopSidebarHidden;
  const [sectionOrder, setSectionOrder] = useState(() => {
    const saved = readSidebarPreference(`${preferenceKey}:order`, []);
    const valid = Array.isArray(saved)
      ? saved.filter((section): section is SidebarSection => SIDEBAR_SECTION_ORDER.includes(section))
      : [];
    const previousDefault = 'main,orders,delivery,customers,reports,inventory,procurement,catalog,finance,centers,marketplace,admin';
    return valid.join(',') === previousDefault
      ? [...SIDEBAR_SECTION_ORDER]
      : [...new Set([...valid, ...SIDEBAR_SECTION_ORDER])];
  });
  const [editingSidebar, setEditingSidebar] = useState(false);
  const [draggedSection, setDraggedSection] = useState<SidebarSection | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    const saved = readSidebarPreference(`${preferenceKey}:collapsed`, {});
    return Object.fromEntries(SIDEBAR_SECTION_ORDER.map((section) => [
      section,
      saved && typeof saved === 'object' && section in saved
        && typeof saved[section as keyof typeof saved] === 'boolean'
        ? saved[section as keyof typeof saved]
        : section !== 'main',
    ]));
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
        (!item.permission || can(item.permission)) &&
        (!item.permissionsAny || item.permissionsAny.some((permission) => can(permission))) &&
        (!item.superAdminOnly || user?.role === 'super_admin') &&
        (!item.ownerOnly || isAdmin) &&
        !runtime.navigation.hidden.has(item.id) &&
        canAccessModule(moduleForPath(item.route)) &&
        canAccessPath(item.route),
      )
      .sort((a, b) => (order.get(a.id) ?? 999) - (order.get(b.id) ?? 999));
  }, [can, user?.role, isAdmin, canAccessModule, canAccessPath, runtime]);
  // Reuse the exact same permission,
  // organization-module and route filters as every other navigation entry.
  const workspaceTabs = [
    [APP_ROUTES.dashboard, 'نظرة عامة', 'Overview'],
    [APP_ROUTES.sales, 'الطلبات', 'Orders'],
    [APP_ROUTES.customers, 'العملاء', 'Customers'],
    [APP_ROUTES.reports, 'التقارير', 'Reports'],
  ].filter(([href]) => visibleItems.some(item => item.route === href))
    .map(([href, arLabel, enLabel]) => ({ href, label: ar ? arLabel : enLabel }));
  const canOpenPos = visibleItems.some((item) => item.id === 'pos');
  const orderTrackingEnabled = canAccessModule('pos') && canAccessPath(APP_ROUTES.floorPlan) && !isPosRoute && (canViewFloorPlan || canOpenPos);
  const activeOrderCount = useActiveOrderCount(branchFilter || user?.branch_id || '', orderTrackingEnabled);
  const quickCreateActions = useMemo(() => [
    { id: 'pos-sale', to: APP_ROUTES.pos, ar: 'طلب / فاتورة بيع', en: 'New POS order', allowed: canOpenPos && can('pos.order.create'), icon: <ShoppingCart className="h-4 w-4" /> },
    { id: 'new-customer', to: `${APP_ROUTES.customers}?new=1`, ar: 'عميل جديد', en: 'New customer', allowed: can('customers.manage') && can('customers.view') && canAccessModule('customers') && canAccessPath(APP_ROUTES.customers), icon: <Users className="h-4 w-4" /> },
    { id: 'new-product', to: `${APP_ROUTES.products}?new=1`, ar: 'منتج جديد', en: 'New product', allowed: can('products.create') && can('products.view') && canAccessModule('catalog') && canAccessPath(APP_ROUTES.products), icon: <Package className="h-4 w-4" /> },
    { id: 'new-purchase', to: APP_ROUTES.purchases, ar: 'فاتورة شراء', en: 'Purchases', allowed: can('purchases.view') && (can('purchases.manage') || can('procurement.order.create')) && canAccessModule('purchases') && canAccessPath(APP_ROUTES.purchases), icon: <Truck className="h-4 w-4" /> },
    { id: 'stock-transfer', to: APP_ROUTES.transfers, ar: 'تحويل مخزون', en: 'Stock transfers', allowed: can('inventory.view') && can('inventory.transfer.create') && canAccessModule('inventory') && canAccessPath(APP_ROUTES.transfers), icon: <ArrowLeftRight className="h-4 w-4" /> },
    { id: 'stock-count', to: APP_ROUTES.stockCounts, ar: 'جرد مخزني', en: 'Stock counts', allowed: can('inventory.view') && can('inventory.count.create') && canAccessModule('inventory') && canAccessPath(APP_ROUTES.stockCounts), icon: <ClipboardCheck className="h-4 w-4" /> },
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
  const grouped = useMemo(() => visibleItems.reduce<Partial<Record<SidebarSection, typeof visibleItems>>>((acc, item) => {
    const section = sidebarSectionForItem(item);
    (acc[section] ??= []).push(item);
    return acc;
  }, {}), [visibleItems]);

  const workspace = workspaceSectionForPath(location.pathname);
  const sectionLinks = location.pathname === APP_ROUTES.financeCenter ? [] : workspace?.section.links.filter((link) => {
    const menuItem = MENU_ITEMS.find((item) => item.route === link.route);
    if (menuItem) return visibleItems.includes(menuItem);
    return !!link.permission && can(link.permission) &&
      canAccessModule(moduleForPath(link.route)) && canAccessPath(link.route);
  }) ?? [];

  const activeSidebarItem = visibleItems
    .filter((item) => location.pathname === item.route || location.pathname.startsWith(`${item.route}/`))
    .reduce<(typeof visibleItems)[number] | undefined>((best, item) => !best || item.route.length > best.route.length ? item : best, undefined)
    ?? visibleItems.find((item) => item.route === workspace?.section.anchor);
  const activeMenuGroup = activeSidebarItem ? sidebarSectionForItem(activeSidebarItem) : null;
  const fallbackTitle = activeSidebarItem && businessMenuLabel(
    runtime, activeSidebarItem.id, lang, activeSidebarItem.label?.[lang] ?? t(activeSidebarItem.labelKey),
  );

  const sidebarSectionLabel = (group: SidebarSection) => {
    if (group === 'delivery') return ar ? 'التوصيل' : 'Delivery';
    if (group === 'orders') return ar ? 'المبيعات والطلبات' : 'Sales & orders';
    if (group === 'customers') return ar ? 'العملاء والسجلات' : 'Customers & records';
    if (group === 'reports') return ar ? 'التقارير' : 'Reports';
    if (group === 'inventory') return ar ? 'المخزون' : 'Inventory';
    if (group === 'procurement') return ar ? 'المشتريات' : 'Purchasing';
    if (group === 'finance') return ar ? 'المالية' : 'Finance';
    if (group === 'marketplace') return ar ? 'متجر التطبيقات' : 'Marketplace';
    if (group === 'catalog') return ar ? 'الأصناف والإنتاج' : 'Catalog & production';
    if (group === 'centers') return ar ? 'إدارة الفروع والنظام' : 'Branch & system management';
    if (group === 'admin') return ar ? 'إدارة المنصة' : 'Administration';
    return businessGroupLabel(runtime, group, ar ? 'ar' : 'en', MENU_GROUPS[group][ar ? 'ar' : 'en']);
  };

  useEffect(() => {
    if (!activeMenuGroup) return;
    setCollapsed((current) => current[activeMenuGroup]
      ? { ...current, [activeMenuGroup]: false }
      : current);
  }, [activeMenuGroup]);

  useEffect(() => {
    saveSidebarPreference(`${preferenceKey}:collapsed`, collapsed);
    if (desktopSidebarPreference !== null) saveSidebarPreference(`${preferenceKey}:hidden`, desktopSidebarPreference);
    saveSidebarPreference(`${preferenceKey}:order`, sectionOrder);
  }, [preferenceKey, collapsed, desktopSidebarPreference, sectionOrder]);

  const visibleSections = sectionOrder.filter((section) => grouped[section]?.length);

  function activateSidebarRoute(route: string) {
    prefetchAppRoute(route);
    if (mobileOpen && !desktopWide) {
      setMobileOpen(false);
      mainContentRef.current?.focus({ preventScroll: true });
    }
  }

  function moveSection(section: SidebarSection, target: SidebarSection) {
    if (section === target) return;
    setSectionOrder((current) => {
      const reordered = current.filter((entry) => entry !== section);
      reordered.splice(current.indexOf(target), 0, section);
      return reordered;
    });
  }

  return (
    <div dir={ar ? 'rtl' : 'ltr'} className="premier-backoffice premier-clivo-workspace min-h-screen bg-ui-page text-ui-text overflow-x-clip" data-testid="app-shell" data-mobile-sidebar-open={mobileOpen ? true : undefined}>
      <header
        data-testid="app-header"
        className="premier-workspace-header fixed top-2.5 inset-x-2 sm:inset-x-4 lg:inset-x-5 z-[60] flex h-[68px] min-w-0 items-center justify-between gap-1.5 sm:gap-2 xl:gap-4 rounded-[26px] lg:rounded-full border border-ui-border px-2.5 shadow-ui transition-all duration-200 sm:px-5"
      >
        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2" data-testid="app-header-navigation">
          <button data-testid="sidebar-open" ref={mobileSidebarOpenButton} type="button" onClick={() => setMobileOpen(true)} aria-expanded={mobileOpen} aria-controls="premier-sidebar-navigation" className="shrink-0 rounded-full border border-ui-border bg-ui-page-alt p-2 text-ui-text hover:border-ui-border-strong lg:hidden" aria-label={ar ? 'فتح القائمة' : 'Open sidebar'}>
            <Menu className="h-5 w-5" />
          </button>
          <Link to={APP_ROUTES.dashboard} className="flex shrink-0 items-center pe-1" aria-label="Premier" data-testid="premier-header-logo">
            <span className="lg:hidden"><Logo variant="mark" size={28} tone="navy" showTagline={false} /></span>
            <span className="hidden lg:inline-flex"><Logo variant="horizontal" size={32} tone="navy" showTagline={false} /></span>
          </Link>
          {showBackButton && (
            <button
              data-testid="header-back-button"
              type="button"
              onClick={() => {
                if (window.history.length > 1) navigate(-1);
                else navigate(APP_ROUTES.dashboard);
              }}
              className="flex h-9 w-9 shrink-0 items-center justify-center gap-1.5 rounded-full border border-ui-border bg-ui-page-alt text-xs font-semibold text-ui-text transition hover:border-ui-border-strong hover:bg-ui-surface-raised active:scale-95 2xl:w-auto 2xl:px-3"
              aria-label={ar ? 'رجوع' : 'Back'}
              title={ar ? 'رجوع' : 'Back'}
            >
              {ar ? <ArrowRight className="h-4 w-4" /> : <ArrowLeft className="h-4 w-4" />}
              <span className="hidden 2xl:inline">{ar ? 'رجوع' : 'Back'}</span>
            </button>
          )}
        </div>

        <div className="flex min-w-0 flex-1 items-center gap-1 sm:gap-1.5" data-testid="contextual-header-controls">
          <div className="min-w-0 flex-1">
            <div ref={setTitleTarget} className="workspace-title-target empty:hidden" />
            {fallbackTitle && <h1 title={fallbackTitle} className="workspace-title-fallback workspace-heading">{fallbackTitle}</h1>}
          </div>
          <WorkspaceNavigationTabs links={workspaceTabs} pathname={location.pathname} label={ar ? 'التنقّل الرئيسي' : 'Main navigation'} />
        </div>

        <div className="relative flex shrink-0 items-center justify-end gap-1 sm:gap-1.5" data-testid="app-header-utilities">
          <CommandPaletteTrigger />
          <div className="hidden min-w-0 max-w-[135px] shrink lg:block xl:max-w-[180px]" data-testid="header-branch-wrapper"><BranchScopeSelector compact /></div>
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
            aria-label={ar ? 'قائمة الحساب' : 'Account menu'}
            className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full border border-ui-border bg-ui-primary-soft text-xs font-bold text-ui-primary transition hover:border-ui-border-strong lg:flex"
          >
            {(user?.full_name || user?.email || 'A').slice(0, 2).toUpperCase()}
          </button>
        </div>
      </header>

      <aside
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
                <button type="button" className="rounded-full px-2.5 py-1 text-ui-muted hover:bg-ui-page-alt" onClick={() => setSectionOrder([...SIDEBAR_SECTION_ORDER])}>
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
            if (items.length === 1 && (group === 'delivery' || group === 'main' || group === 'marketplace')) {
              const item = items[0];
              const label = group === 'marketplace' ? (ar ? 'متجر التطبيقات' : 'Marketplace')
                : businessMenuLabel(runtime, item.id, lang, item.label?.[lang] ?? t(item.labelKey));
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
            const groupClosed = compactSidebar || collapsed[group];
            const label = sidebarSectionLabel(group);
            return (
              <section key={group} data-testid={`nav-group-${group}`} className="mb-1">
                <button
                  data-testid={`nav-group-toggle-${group}`}
                  type="button"
                  onClick={() => {
                    if (compactSidebar) {
                      setDesktopSidebarHidden(false);
                      setCollapsed(v => ({ ...v, [group]: false }));
                      return;
                    }
                    setCollapsed((v) => ({ ...v, [group]: !v[group] }));
                  }}
                  aria-label={label}
                  title={compactSidebar ? label : undefined}
                  data-active-group={activeMenuGroup === group ? '' : undefined}
                  aria-expanded={!groupClosed}
                  aria-controls={`nav-group-items-${group}`}
                  className="flex min-h-11 w-full items-center justify-between rounded-[14px] px-3.5 py-2 text-sm font-semibold text-ui-text transition hover:bg-ui-page-alt"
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
                  className={`premier-motion-nav-panel ${groupClosed ? 'premier-motion-nav-panel--closed' : ''}`}
                >
                  <div className="premier-motion-nav-panel-inner">
                    <div className="mb-2 ms-5 mt-1 space-y-0.5 border-s border-ui-border ps-2">
                    {items.map((item) => (
                      <Link
                        data-testid={`nav-item-${item.id}`}
                        key={item.id}
                        to={item.route}
                        onPointerEnter={(event) => { if (event.pointerType === 'mouse') prefetchAppRoute(item.route); }}
                        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) prefetchAppRoute(item.route); }}
                        onClick={() => activateSidebarRoute(item.route)}
                        tabIndex={groupClosed ? -1 : undefined}
                        aria-current={activeSidebarItem?.id === item.id ? 'page' : undefined}
                        className={`group flex min-h-10 items-center rounded-xl px-3 text-[13px] transition-colors ${activeSidebarItem?.id === item.id ? 'bg-ui-primary font-semibold text-ui-primary-fg shadow-ui-sm' : 'font-medium text-ui-text hover:bg-ui-page-alt'}`}
                      >
                        <span className="flex-1 truncate">{businessMenuLabel(
                          runtime,
                          item.id,
                          ar ? 'ar' : 'en',
                          item.label ? item.label[ar ? 'ar' : 'en'] : item.labelKey ? t(item.labelKey) : item.id,
                        )}</span>
                      </Link>
                    ))}
                    </div>
                  </div>
                </div>
              </section>
            );
          })}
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

      <div data-testid="app-content-shell" className={`min-h-screen pt-[78px] transition-all duration-200 ${desktopSidebarHidden ? 'lg:ms-[96px]' : 'lg:ms-[276px]'}`}>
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
              <div ref={setPrimaryActionTarget} data-testid="workspace-primary-target" className="shrink-0 empty:hidden" />
              {sectionLinks.length > 1 && workspace && (
                <WorkspaceDisclosure className="header-disclosure" testId="workspace-mobile-pages" align="start" closeKey={location.pathname}
                  label={<><Layers size={15} aria-hidden="true" /><span className="sr-only xl:not-sr-only">{ar ? 'القسم' : 'Section'}</span></>}>
                  <nav data-testid="workspace-section-navigation" className="grid gap-1" aria-label={ar ? 'صفحات القسم' : 'Pages in this section'}>
                    {sectionLinks.map(link => (
                      <Link key={link.route} to={link.route} aria-current={workspace.route === link.route ? 'page' : undefined}
                        onFocus={(event) => { if (event.currentTarget.matches(':focus-visible')) prefetchAppRoute(link.route); }}
                        onClick={event => { prefetchAppRoute(link.route); event.currentTarget.closest('details')?.removeAttribute('open'); }}
                        className="flex min-h-10 items-center rounded-lg px-2 text-sm text-ui-text hover:bg-ui-page-alt aria-[current=page]:bg-ui-primary-soft aria-[current=page]:font-semibold">
                        {link.label[ar ? 0 : 1]}
                      </Link>
                    ))}
                  </nav>
                </WorkspaceDisclosure>
              )}
              <div ref={setToolbarTarget} data-testid="workspace-actions" className="workspace-inline-actions empty:hidden" />
              <WorkspaceDisclosure className="header-disclosure workspace-filter-disclosure" testId="workspace-filters" align="start" closeKey={location.key}
                label={<><SlidersHorizontal size={15} aria-hidden="true" /><span className="sr-only xl:not-sr-only">{ar ? 'الفلاتر' : 'Filters'}</span></>}>
                <div ref={setFilterTarget} data-testid="workspace-filter-target" className="space-y-3" />
              </WorkspaceDisclosure>
            </div>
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
      <Modal open={accountOpen} onClose={() => setAccountOpen(false)} title={ar ? 'الحساب' : 'Account'} size="sm" manageFocus>
        <p className="mb-3 truncate font-semibold text-ui-text">{user?.full_name || user?.email}</p>
        <div className="grid gap-2">
          {canOpenSettings && <Link to={APP_ROUTES.settings} onClick={() => setAccountOpen(false)}
            className="flex items-center gap-2 rounded-lg border border-ui-border px-3 py-2 text-sm hover:bg-ui-page-alt">
            <Settings className="h-4 w-4" />{ar ? 'الإعدادات' : 'Settings'}
          </Link>}
          {websiteBranchId && websiteOrigin &&
            <Link to={`/website-contact/${websiteBranchId}`} onClick={() => setAccountOpen(false)}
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
              setAccountOpen(false);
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
      <Modal open={helpOpen} onClose={() => setHelpOpen(false)} title={ar ? 'اختصارات لوحة المفاتيح والمساعدة' : 'Keyboard shortcuts & help'} size="sm">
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
              onClick={() => { setHelpOpen(false); navigate(APP_ROUTES.settings); }}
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
