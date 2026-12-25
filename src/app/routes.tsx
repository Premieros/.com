import { OrganizationAddonsEnabledContext } from '@/core/modules/organizationAddons';
import { OrganizationAddonPage, PilotSalesPage, PilotPaymentsPage } from '@/features/accounting/components/OrganizationAddonPage';
import { Suspense, lazy, type ReactNode } from 'react';
import { Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { useRoles } from '../context/RolesContext';
import { Layout } from '../components/Layout';
import { useCan, isAdminRole, type Permission } from '../lib/permissions';
import { APP_ROUTES, type AppRoute } from '@/core/navigation/routes';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { moduleForPath, moduleForRoute, type OrganizationModuleKey } from '@/core/modules/module.config';
import { PageLoadFallback } from '@/components/PageProgressLoader';
import { pilotFinanceConfig, type IsolatedIncomingChequePilot } from '@/features/accounting/services/useIncomingChequePilotReads';

const DeliveryWorkspacePage = lazy(() => import('../features/operations/delivery/DeliveryWorkspacePage'));
const LoginPage = lazy(() => import('../features/auth/pages/LoginPage').then(m => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('../features/auth/pages/RegisterPage').then(m => ({ default: m.RegisterPage })));
const PublicSupportPage = lazy(() => import('../features/support/PublicSupportPage').then(m => ({ default: m.PublicSupportPage })));
const CustomerOrderPage = lazy(() => import('../features/customer/pages/CustomerOrderPage').then(m => ({ default: m.CustomerOrderPage })));
const CustomerTrackPage = lazy(() => import('../features/customer/pages/CustomerTrackPage').then(m => ({ default: m.CustomerTrackPage })));
const BranchWebsiteContactEditor = lazy(() => import('../features/support/BranchWebsiteContactEditor').then(m => ({ default: m.BranchWebsiteContactEditor })));
const WebsiteEditorBridgePage = lazy(() => import('../features/qr/WebsiteEditorBridgePage').then(m => ({ default: m.WebsiteEditorBridgePage })));
const DashboardPage = lazy(() => import('../features/dashboard/pages/DashboardEnhancedPage').then(m => ({ default: m.DashboardEnhancedPage })));
const V2GatewayPage = lazy(() => import('../v2/pages/V2GatewayPage').then(m => ({ default: m.V2GatewayPage })));
const OperationsCenterPage = lazy(() => import('../features/operations/pages/OperationsCenterPage').then(m => ({ default: m.OperationsCenterPage })));
const InventoryCenterPage = lazy(() => import('../features/inventory/pages/InventoryCenterPage').then(m => ({ default: m.InventoryCenterPage })));
const ProcurementCenterPage = lazy(() => import('../features/trade/pages/ProcurementCenterPage').then(m => ({ default: m.ProcurementCenterPage })));
const PeopleCenterPage = lazy(() => import('../features/parties/pages/PeopleCenterPage').then(m => ({ default: m.PeopleCenterPage })));
const FinanceCenterPage = lazy(() => import('../features/accounting/pages/FinanceCenterPage').then(m => ({ default: m.FinanceCenterPage })));
const AdministrationCenterPage = lazy(() => import('../features/admin/pages/AdministrationCenterPage').then(m => ({ default: m.AdministrationCenterPage })));
const PosWorkspacePage = lazy(() => import('../features/pos/pages/PosWorkspacePage').then(m => ({ default: m.PosWorkspacePage })));
const OrderBoardPage = lazy(() => import('../features/pos/pages/OrderBoardPage').then(m => ({ default: m.OrderBoardPage })));
const StockHealthPage = lazy(() => import('../features/inventory/pages/StockHealthPage').then(m => ({ default: m.StockHealthPage })));
const OrderHoursPage = lazy(() => import('../features/reporting/pages/OrderHoursPage').then(m => ({ default: m.OrderHoursPage })));
const ActiveOrdersPage = lazy(() => import('../features/pos/pages/ActiveOrdersPage').then(m => ({ default: m.ActiveOrdersPage })));
const ProductsPage = lazy(() => import('../features/catalog/pages/ProductsPage').then(m => ({ default: m.ProductsPage })));
const ProductDetailPage = lazy(() => import('../features/catalog/pages/ProductDetailPage').then(m => ({ default: m.ProductDetailPage })));
const PricingPage = lazy(() => import('../features/catalog/pages/PricingPage').then(m => ({ default: m.PricingPage })));
const ProductSetupWizardPage = lazy(() => import('../features/catalog/pages/ProductSetupWizardPage').then(m => ({ default: m.ProductSetupWizardPage })));
const ProductModifiersPage = lazy(() => import('../features/catalog/pages/ProductModifiersPage').then(m => ({ default: m.ProductModifiersPage })));
const ProductModifierOptionsPage = lazy(() => import('../features/catalog/pages/ProductModifierOptionsPage').then(m => ({ default: m.ProductModifierOptionsPage })));
const CategoriesPage = lazy(() => import('../features/catalog/pages/CategoriesPage').then(m => ({ default: m.CategoriesPage })));
const StockBalancesPage = lazy(() => import('../features/inventory/pages/StockBalancesPage').then(m => ({ default: m.StockBalancesPage })));
const InventoryPage = lazy(() => import('../features/inventory/pages/InventoryPage').then(m => ({ default: m.InventoryPage })));
const WarehousesPage = lazy(() => import('../features/inventory/pages/WarehousesPage').then(m => ({ default: m.WarehousesPage })));
const RawMaterialsPage = lazy(() => import('../features/manufacturing/pages/RawMaterialsPage').then(m => ({ default: m.RawMaterialsPage })));
const TransfersPage = lazy(() => import('../features/inventory/pages/TransfersPage').then(m => ({ default: m.TransfersPage })));
const InventoryLedgerPage = lazy(() => import('../features/inventory/pages/InventoryLedgerPage').then(m => ({ default: m.InventoryLedgerPage })));
const StockCountsPage = lazy(() => import('../features/inventory/pages/StockCountsPage').then(m => ({ default: m.StockCountsPage })));
const InventoryBatchesPage = lazy(() => import('../features/inventory/pages/InventoryBatchesPage').then(m => ({ default: m.InventoryBatchesPage })));
const StockValuationPage = lazy(() => import('../features/inventory/pages/StockValuationPage').then(m => ({ default: m.StockValuationPage })));
const LowStockAlertsPage = lazy(() => import('../features/inventory/pages/LowStockAlertsPage').then(m => ({ default: m.LowStockAlertsPage })));
const CostingCenterPage = lazy(() => import('../features/costing/pages/CostingCenterPage').then(m => ({ default: m.CostingCenterPage })));
const ProductionOrdersPage = lazy(() => import('../features/manufacturing/pages/ProductionOrdersPage').then(m => ({ default: m.ProductionOrdersPage })));
const InventoryUnitsPage = lazy(() => import('../features/catalog/pages/InventoryUnitsPage').then(m => ({ default: m.InventoryUnitsPage })));
const WasteCenterPage = lazy(() => import('../features/inventory/pages/WasteCenterPage').then(m => ({ default: m.WasteCenterPage })));
const KitchenDisplayPage = lazy(() => import('../features/inventory/pages/KitchenDisplayPage').then(m => ({ default: m.KitchenDisplayPage })));
const KitchenStationsPage = lazy(() => import('../features/catalog/pages/KitchenStationsPage').then(m => ({ default: m.KitchenStationsPage })));
const BranchesPage = lazy(() => import('../features/admin/pages/BranchesPage').then(m => ({ default: m.BranchesPage })));
const PurchasesPage = lazy(() => import('../features/trade/pages/PurchasesPage').then(m => ({ default: m.PurchasesPage })));
const PurchaseRequestsPage = lazy(() => import('../features/trade/pages/PurchaseRequestsPage').then(m => ({ default: m.PurchaseRequestsPage })));
const RfqsPage = lazy(() => import('../features/trade/pages/RfqsPage').then(m => ({ default: m.RfqsPage })));
const ReceivingPage = lazy(() => import('../features/trade/pages/ReceivingPage').then(m => ({ default: m.ReceivingPage })));
const CustomersPage = lazy(() => import('../features/parties/pages/CustomersPage').then(m => ({ default: m.CustomersPage })));
const BusinessRecordsPage = lazy(() => import('../features/operations/pages/BusinessRecordsPage').then(m => ({ default: m.BusinessRecordsPage })));
const SuppliersPage = lazy(() => import('../features/parties/pages/SuppliersPage').then(m => ({ default: m.SuppliersPage })));
const ExpensesPage = lazy(() => import('../features/trade/pages/ExpensesPage').then(m => ({ default: m.ExpensesPage })));
const SalesPage = lazy(() => import('../features/trade/pages/SalesPage').then(m => ({ default: m.SalesPage })));
const ShiftsPage = lazy(() => import('../features/trade/pages/ShiftsPage').then(m => ({ default: m.ShiftsPage })));
const ReportsCenterPage = lazy(() => import('../features/reporting/pages/ReportsCenterPage').then(m => ({ default: m.ReportsCenterPage })));
const ReportFullPage = lazy(() => import('../features/reporting/pages/ReportFullPage').then(m => ({ default: m.ReportFullPage })));
const ConsumptionReportPage = lazy(() => import('../features/reporting/pages/ConsumptionReportPage').then(m => ({ default: m.ConsumptionReportPage })));
const MonthCloseReviewPage = lazy(() => import('../features/reporting/pages/MonthCloseReviewPage').then(m => ({ default: m.MonthCloseReviewPage })));
const PeriodCloseDocumentsPage = lazy(() => import('../features/reporting/pages/PeriodCloseDocumentsPage').then(m => ({ default: m.PeriodCloseDocumentsPage })));
const AccountsPage = lazy(() => import('../features/accounting/pages/AccountsPage').then(m => ({ default: m.AccountsPage })));
const OpeningBalancesPage = lazy(() => import('../features/accounting/pages/OpeningBalancesPage').then(m => ({ default: m.OpeningBalancesPage })));
const EmployeeReceivablesPage = lazy(() => import('../features/accounting/pages/EmployeeReceivablesPage').then(m => ({ default: m.EmployeeReceivablesPage })));
const PaymentsPage = lazy(() => import('../features/accounting/pages/PaymentsPage').then(m => ({ default: m.PaymentsPage })));
const JournalPage = lazy(() => import('../features/accounting/pages/JournalPage').then(m => ({ default: m.JournalPage })));
const TreasuryPage = lazy(() => import('../features/accounting/pages/TreasuryPage').then(m => ({ default: m.TreasuryPage })));
const ReconciliationPage = lazy(() => import('../features/accounting/pages/ReconciliationPage').then(m => ({ default: m.ReconciliationPage })));
const UsersPage = lazy(() => import('../features/admin/pages/UsersPage').then(m => ({ default: m.UsersPage })));
const PermissionsPage = lazy(() => import('../features/admin/pages/PermissionsPage').then(m => ({ default: m.PermissionsPage })));
const ApprovalCenterPage = lazy(() => import('../features/admin/pages/ApprovalCenterPage').then(m => ({ default: m.ApprovalCenterPage })));
const AuditLogPage = lazy(() => import('../features/reporting/pages/AuditLogPage').then(m => ({ default: m.AuditLogPage })));
const AssistantChatPage = lazy(() => import('../features/ai/AssistantChatPage').then(m => ({ default: m.AssistantChatPage })));
const AiConnectionsPage = lazy(() => import('../features/ai/AiConnectionsPage').then(m => ({ default: m.AiConnectionsPage })));
const SettingsControlCenterPage = lazy(() => import('../features/admin/pages/SettingsControlCenterPage').then(m => ({ default: m.SettingsControlCenterPage })));
const IntegrationsHubPage = lazy(() => import('../features/integrations/pages/IntegrationsHubPage').then(m => ({ default: m.IntegrationsHubPage })));
const SuperAdminConsolePage = lazy(() => import('../features/admin/pages/SuperAdminConsolePage').then(m => ({ default: m.SuperAdminConsolePage })));
const SystemHealthPage = lazy(() => import('../features/admin/pages/SystemHealthPage').then(m => ({ default: m.SystemHealthPage })));
const ImportExportCenterPage = lazy(() => import('../features/import-export/pages/ImportExportCenterPage').then(m => ({ default: m.ImportExportCenterPage })));

function PageLoader() {
  return <PageLoadFallback />;
}

/**
 * Lazy page modules may still need a network fetch on first entry. Keep the
 * authenticated app chrome mounted instead of replacing the entire screen.
 * No stale/sensitive records are shown until the scoped query resolves.
 */
function RouteContentFallback() {
  const { lang } = useLanguage();
  return (
    <section role="status" aria-label={lang === 'ar' ? 'جارٍ تحميل محتوى الصفحة' : 'Loading page content'} data-testid="route-content-loading"
      className="min-w-0 space-y-3" aria-busy="true">
      <div className="flex min-h-12 items-center justify-between gap-4">
        <div className="h-6 w-40 motion-safe:animate-pulse rounded-lg bg-ui-page-alt" />
        <div className="h-9 w-36 motion-safe:animate-pulse rounded-lg bg-ui-page-alt" />
      </div>
      <div className="overflow-hidden rounded-xl border border-ui-border bg-ui-surface">
        <div className="h-12 motion-safe:animate-pulse border-b border-ui-border bg-ui-page-alt/70" />
        {Array.from({ length: 7 }, (_, index) => (
          <div key={index} className="flex h-14 items-center gap-6 border-b border-ui-border px-5 last:border-b-0"
            aria-hidden="true">
            <div className="h-3 w-1/4 motion-safe:animate-pulse rounded bg-ui-page-alt" />
            <div className="h-3 w-1/3 motion-safe:animate-pulse rounded bg-ui-page-alt" />
            <div className="h-3 w-1/5 motion-safe:animate-pulse rounded bg-ui-page-alt" />
          </div>
        ))}
      </div>
    </section>
  );
}

function NoAccessPage() {
  return <div className="min-h-screen flex items-center justify-center bg-ui-page p-6"><div className="max-w-md rounded-2xl border border-ui-border bg-ui-surface p-6 text-center shadow-ui-sm"><h1 className="text-lg font-bold text-ui-text">لا توجد شاشة متاحة لهذا المستخدم</h1><p className="mt-2 text-sm text-ui-muted">يرجى مراجعة صلاحيات الدور وتعيين شاشة واحدة على الأقل.</p></div></div>;
}

function resolveLandingRoute(
  can: (permission: Permission) => boolean,
  canAccessModule: (moduleKey: OrganizationModuleKey | null) => boolean,
  canAccessPath: (pathname: string) => boolean,
  role?: string | null,
): string | null {
  if (can('dashboard.view') && canAccessModule(moduleForRoute(APP_ROUTES.dashboard)) && canAccessPath(APP_ROUTES.dashboard)) return APP_ROUTES.dashboard;
  if (role === 'cashier' && can('pos.view') && canAccessModule(moduleForRoute(APP_ROUTES.pos)) && canAccessPath(APP_ROUTES.pos)) return APP_ROUTES.pos;
  const candidates: Array<[Permission, AppRoute]> = [
    ['pos.view', APP_ROUTES.pos], ['pos.kds_view', APP_ROUTES.kitchenDisplay], ['floor_plan.view', APP_ROUTES.floorPlan],
    ['approvals.review', APP_ROUTES.approvals], ['waste.view', APP_ROUTES.wasteCenter],
    ['products.view', APP_ROUTES.products], ['categories.view', APP_ROUTES.categories],
    ['raw_materials.view', APP_ROUTES.rawMaterials], ['inventory.view', APP_ROUTES.inventory],
    ['warehouses.view', APP_ROUTES.warehouses], ['inventory.ledger.view', APP_ROUTES.inventoryLedger],
    ['purchases.view', APP_ROUTES.purchases], ['customers.view', APP_ROUTES.customers], ['suppliers.view', APP_ROUTES.suppliers],
    ['expenses.view', APP_ROUTES.expenses], ['sales.view', APP_ROUTES.sales], ['shifts.view', APP_ROUTES.shifts],
    ['reports.view', APP_ROUTES.reports], ['reports.financial', APP_ROUTES.financialReports], ['accounts.view', APP_ROUTES.accounts],
    ['users.view', APP_ROUTES.users], ['roles.permissions.manage', APP_ROUTES.permissions], ['audit.view', APP_ROUTES.auditLog], ['branches.manage', APP_ROUTES.branches], ['settings.manage', APP_ROUTES.settings],
  ];
  for (const [permission, route] of candidates) {
    if (can(permission) && canAccessModule(moduleForRoute(route)) && canAccessPath(route)) return route;
  }
  return null;
}

function ProtectedRoute({ children, permission, permissionsAny, fullscreen, superAdminOnly = false, ownerOnly = false }: { children: ReactNode; permission?: Permission; permissionsAny?: Permission[]; fullscreen?: boolean; superAdminOnly?: boolean; ownerOnly?: boolean }) {
  const { session, loading, user } = useAuth();
  const { loading: rolesLoading } = useRoles();
  const { loading: modulesLoading, canAccessModule, canAccessPath } = useOrganizationModules();
  const location = useLocation();
  const can = useCan();
  if (loading || rolesLoading || modulesLoading) return <PageLoader />;
  if (!session) return <Navigate to={APP_ROUTES.login} replace />;
  if (!user) return <PageLoader />;
  const landingRoute = resolveLandingRoute(can, canAccessModule, canAccessPath, user.role);
  const routeModule = moduleForPath(location.pathname);
  if (location.pathname !== APP_ROUTES.aiConnections && location.pathname !== APP_ROUTES.assistantChat && (!canAccessModule(routeModule) || !canAccessPath(location.pathname))) return landingRoute ? <Navigate to={landingRoute} replace /> : <NoAccessPage />;
  if (superAdminOnly && user.role !== 'super_admin') return landingRoute ? <Navigate to={landingRoute} replace /> : <NoAccessPage />;
  if (ownerOnly && !isAdminRole(user.role)) return landingRoute ? <Navigate to={landingRoute} replace /> : <NoAccessPage />;
  if (permission && !can(permission)) return landingRoute ? <Navigate to={landingRoute} replace /> : <NoAccessPage />;
  if (permissionsAny && !permissionsAny.some((candidate) => can(candidate))) return landingRoute ? <Navigate to={landingRoute} replace /> : <NoAccessPage />;
  if (fullscreen) return <>{children}</>;
  return <Layout><Suspense fallback={<RouteContentFallback />}>{children}</Suspense></Layout>;
}

function PublicRoute({ children }: { children: ReactNode }) {
  const { session, loading, user } = useAuth();
  const { loading: rolesLoading } = useRoles();
  const { loading: modulesLoading, canAccessModule, canAccessPath } = useOrganizationModules();
  const can = useCan();
  if (loading || rolesLoading || modulesLoading) return <PageLoader />;
  if (session && user) { const landingRoute = resolveLandingRoute(can, canAccessModule, canAccessPath, user.role); return landingRoute ? <Navigate to={landingRoute} replace /> : <NoAccessPage />; }
  return <>{children}</>;
}

function DefaultRoute() {
  const { session, loading, user } = useAuth();
  const { loading: rolesLoading } = useRoles();
  const { loading: modulesLoading, canAccessModule, canAccessPath } = useOrganizationModules();
  const can = useCan();
  if (loading || rolesLoading || modulesLoading) return <PageLoader />;
  if (!session) return <Navigate to={APP_ROUTES.login} replace />;
  if (!user) return <PageLoader />;
  const landingRoute = resolveLandingRoute(can, canAccessModule, canAccessPath, user.role);
  return landingRoute ? <Navigate to={landingRoute} replace /> : <NoAccessPage />;
}

// Explicit injection only in a trusted isolated harness. App.tsx continues
// to render <AppRoutes /> and never reads pilot config from URL or storage.
export function AppRoutes({isolatedChequePilot,organizationAddons=false}:{isolatedChequePilot?:IsolatedIncomingChequePilot;organizationAddons?:boolean}={}) {
  return (
    <OrganizationAddonsEnabledContext.Provider value={organizationAddons}>
    <Suspense fallback={<PageLoader />}>
      <Routes>
        <Route path={APP_ROUTES.login} element={<PublicRoute><LoginPage /></PublicRoute>} />
        <Route path={APP_ROUTES.register} element={<PublicRoute><RegisterPage /></PublicRoute>} />
        <Route path="/website-editor" element={<WebsiteEditorBridgePage />} />
        <Route path="/customer-support/:branchId" element={<PublicSupportPage />} />
        <Route path={APP_ROUTES.customerOrder} element={<CustomerOrderPage />} />
        <Route path="/track" element={<CustomerTrackPage />} />
        <Route path="/track/:orderId" element={<CustomerTrackPage />} />
        <Route path="/website-contact/:branchId" element={<ProtectedRoute permissionsAny={["website.edit"]} fullscreen><BranchWebsiteContactEditor /></ProtectedRoute>} />
        <Route path={APP_ROUTES.frontendV2} element={<ProtectedRoute fullscreen><V2GatewayPage /></ProtectedRoute>} />
        <Route path={`${APP_ROUTES.frontendV2}/pos`} element={<ProtectedRoute permission="pos.view" fullscreen><Navigate to={APP_ROUTES.pos} replace /></ProtectedRoute>} />
        <Route path={`${APP_ROUTES.frontendV2}/shifts`} element={<ProtectedRoute permission="shifts.view" fullscreen><Navigate to={APP_ROUTES.shifts} replace /></ProtectedRoute>} />
        <Route path={APP_ROUTES.dashboard} element={<ProtectedRoute permission="dashboard.view"><DashboardPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.operationsCenter} element={<ProtectedRoute permission="dashboard.view"><OperationsCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.inventoryCenter} element={<ProtectedRoute permission="inventory.view"><InventoryCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.procurementCenter} element={<ProtectedRoute permission="purchases.view"><ProcurementCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.peopleCenter} element={<ProtectedRoute permissionsAny={["customers.view", "suppliers.view"]}><PeopleCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.financeCenter} element={<ProtectedRoute permissionsAny={["accounts.view", "expenses.view", "sales.view", "shifts.view", "reports.view", "reports.financial", "reports.costing"]}>{isolatedChequePilot ? <FinanceCenterPage isolatedIncomingChequeRuntime={pilotFinanceConfig(isolatedChequePilot)} /> : organizationAddons?<OrganizationAddonPage kind="finance"/>:<FinanceCenterPage />}</ProtectedRoute>} />
        <Route path={APP_ROUTES.administrationCenter} element={<ProtectedRoute permissionsAny={["branches.manage", "users.view", "roles.permissions.manage", "approvals.review", "audit.view", "settings.manage"]}><AdministrationCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.manufacturingCenter} element={<Navigate to={APP_ROUTES.inventoryUnits} replace />} />
        <Route path={APP_ROUTES.pos} element={<ProtectedRoute permission="pos.view" fullscreen><PosWorkspacePage /></ProtectedRoute>} />
        <Route path={`${APP_ROUTES.pos}/:orderId`} element={<ProtectedRoute permission="pos.view" fullscreen><PosWorkspacePage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.delivery} element={<ProtectedRoute permission="pos.view"><DeliveryWorkspacePage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.driveThru} element={<ProtectedRoute permission="pos.view" fullscreen><Navigate to={APP_ROUTES.pos} replace state={{ startStep: 'car' }} /></ProtectedRoute>} />
        <Route path={APP_ROUTES.orderBoard} element={<ProtectedRoute permission="floor_plan.view"><OrderBoardPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.floorPlan} element={<ProtectedRoute permission="floor_plan.view"><ActiveOrdersPage /></ProtectedRoute>} />
        <Route path="/kitchen" element={<ProtectedRoute permission="pos.kds_view"><Navigate to={APP_ROUTES.kitchenDisplay} replace /></ProtectedRoute>} />
        <Route path="/tables" element={<ProtectedRoute permission="floor_plan.view"><Navigate to={APP_ROUTES.floorPlan} replace /></ProtectedRoute>} />
        <Route path={APP_ROUTES.products} element={<ProtectedRoute permission="products.view"><ProductsPage /></ProtectedRoute>} />
        <Route path={`${APP_ROUTES.products}/:productId`} element={<ProtectedRoute permission="products.view"><ProductDetailPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.pricing} element={<ProtectedRoute permission="products.view"><PricingPage /></ProtectedRoute>} />
        <Route path={`${APP_ROUTES.products}/setup`} element={<ProtectedRoute permission="products.create"><ProductSetupWizardPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.productModifiers} element={<ProtectedRoute permission="products.modifiers.manage"><ProductModifiersPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.productModifierOptions} element={<ProtectedRoute permission="products.modifiers.manage"><ProductModifierOptionsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.categories} element={<ProtectedRoute permission="categories.view"><CategoriesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.components} element={<Navigate to={APP_ROUTES.products} replace />} />
        <Route path={APP_ROUTES.inventoryUnits} element={<ProtectedRoute permission="raw_materials.view"><InventoryUnitsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.wasteCenter} element={<ProtectedRoute permission="waste.view"><WasteCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.kitchenDisplay} element={<ProtectedRoute permission="pos.kds_view"><KitchenDisplayPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.kitchenStations} element={<ProtectedRoute permission="settings.manage"><KitchenStationsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.stockHealth} element={<ProtectedRoute permission="inventory.view"><StockHealthPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.stockBalances} element={<ProtectedRoute permission="inventory.view"><StockBalancesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.inventory} element={<ProtectedRoute permission="inventory.view"><InventoryPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.warehouses} element={<ProtectedRoute permission="warehouses.view"><WarehousesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.rawMaterials} element={<ProtectedRoute permission="raw_materials.view"><RawMaterialsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.recipes} element={<Navigate to={APP_ROUTES.products} replace />} />
        <Route path={APP_ROUTES.production} element={<ProtectedRoute permission="production.view"><ProductionOrdersPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.productionUnits} element={<Navigate to={APP_ROUTES.inventoryUnits} replace />} />
        <Route path={APP_ROUTES.transfers} element={<ProtectedRoute permission="inventory.view"><TransfersPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.inventoryLedger} element={<ProtectedRoute permission="inventory.ledger.view"><InventoryLedgerPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.stockCounts} element={<ProtectedRoute permission="inventory.view"><StockCountsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.inventoryBatches} element={<ProtectedRoute permission="inventory.view"><InventoryBatchesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.stockValuation} element={<ProtectedRoute permission="inventory.ledger.view"><StockValuationPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.lowStockAlerts} element={<ProtectedRoute permission="inventory.view"><LowStockAlertsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.costingCenter} element={<ProtectedRoute permission="reports.costing"><CostingCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.branches} element={<ProtectedRoute permission="branches.manage"><BranchesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.purchases} element={<ProtectedRoute permission="purchases.view"><PurchasesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.purchaseRequests} element={<ProtectedRoute permission="purchases.requests"><PurchaseRequestsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.rfqs} element={<ProtectedRoute permission="purchases.rfq"><RfqsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.receiving} element={<ProtectedRoute permission="purchases.receiving"><ReceivingPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.customers} element={<ProtectedRoute permission="customers.view"><CustomersPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.businessRecords} element={<ProtectedRoute permissionsAny={["customers.view", "suppliers.view", "products.view"]}><BusinessRecordsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.suppliers} element={<ProtectedRoute permission="suppliers.view"><SuppliersPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.expenses} element={<ProtectedRoute permission="expenses.view"><ExpensesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.sales} element={<ProtectedRoute permission="sales.view">{isolatedChequePilot ? <PilotSalesPage pilot={isolatedChequePilot} /> : organizationAddons?<OrganizationAddonPage kind="sales"/>:<SalesPage />}</ProtectedRoute>} />
        <Route path={APP_ROUTES.shifts} element={<ProtectedRoute permission="shifts.view"><ShiftsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.orderHours} element={<ProtectedRoute permission="reports.view"><OrderHoursPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.reports} element={<ProtectedRoute permissionsAny={["reports.view", "reports.financial"]}><ReportsCenterPage /></ProtectedRoute>} />
        <Route path="/reports/view" element={<ProtectedRoute permissionsAny={["reports.view", "reports.financial"]}><ReportFullPage /></ProtectedRoute>} />
        <Route path="/reports/consumption" element={<ProtectedRoute permission="reports.view"><ConsumptionReportPage /></ProtectedRoute>} />
        <Route path="/reports/month-review" element={<ProtectedRoute permission="reports.view"><MonthCloseReviewPage /></ProtectedRoute>} />
        <Route path="/reports/period-documents" element={<ProtectedRoute permission="reports.view"><PeriodCloseDocumentsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.financialReports} element={<ProtectedRoute permission="reports.financial"><ReportsCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.accounting} element={<ProtectedRoute permission="reports.financial"><Navigate to={APP_ROUTES.financialReports} replace /></ProtectedRoute>} />
        <Route path={APP_ROUTES.accounts} element={<ProtectedRoute permission="accounts.view"><AccountsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.openingBalances} element={<ProtectedRoute permission="accounts.view"><OpeningBalancesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.employeeReceivables} element={<ProtectedRoute permission="accounts.view"><EmployeeReceivablesPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.payments} element={<ProtectedRoute permission="accounts.view">{isolatedChequePilot ? <PilotPaymentsPage pilot={isolatedChequePilot} /> : organizationAddons?<OrganizationAddonPage kind="payments"/>:<PaymentsPage />}</ProtectedRoute>} />
        <Route path={APP_ROUTES.journal} element={<ProtectedRoute permission="accounts.view"><JournalPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.treasury} element={<ProtectedRoute permission="accounts.view"><TreasuryPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.reconciliation} element={<ProtectedRoute permission="accounts.view"><ReconciliationPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.users} element={<ProtectedRoute permission="users.view"><UsersPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.permissions} element={<ProtectedRoute permission="roles.permissions.manage"><PermissionsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.employees} element={<ProtectedRoute permission="users.view"><Navigate to={APP_ROUTES.users} replace /></ProtectedRoute>} />
        <Route path={APP_ROUTES.approvals} element={<ProtectedRoute permission="approvals.review"><ApprovalCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.auditLog} element={<ProtectedRoute permission="audit.view"><AuditLogPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.assistantChat} element={<ProtectedRoute><AssistantChatPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.aiConnections} element={<ProtectedRoute><AiConnectionsPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.settings} element={<ProtectedRoute permission="settings.manage"><SettingsControlCenterPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.integrations} element={<ProtectedRoute permission="settings.manage"><IntegrationsHubPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.superAdmin} element={<ProtectedRoute superAdminOnly><SuperAdminConsolePage organizationAddons={organizationAddons} /></ProtectedRoute>} />
        <Route path={APP_ROUTES.basicSettings} element={<ProtectedRoute permission="settings.manage"><Navigate to={APP_ROUTES.settings} replace /></ProtectedRoute>} />
        <Route path={APP_ROUTES.systemHealth} element={<ProtectedRoute permission="settings.manage"><SystemHealthPage /></ProtectedRoute>} />
        <Route path={APP_ROUTES.importExport} element={<ProtectedRoute permission="settings.manage"><ImportExportCenterPage /></ProtectedRoute>} />
        <Route path="*" element={<DefaultRoute />} />
      </Routes>
    </Suspense>
    </OrganizationAddonsEnabledContext.Provider>
  );
}
