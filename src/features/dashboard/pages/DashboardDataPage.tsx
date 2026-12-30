import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowDown, ArrowUp, ArrowUpRight, BarChart3, CreditCard,
  RefreshCw, Wallet, ReceiptText,
  Calculator, ShoppingCart, TrendingUp, Package, Layers3,
} from 'lucide-react';
import { reporting, supabase } from '@/api';
import { useLanguage } from '@/context/LanguageContext';
import { useAuth } from '@/context/AuthContext';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useSettings } from '@/context/SettingsContext';
import { useBranches } from '@/hooks/useBranches';
import { useCan, type Permission } from '@/lib/permissions';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { formatFinancialCurrency, formatNumber, formatPercent } from '@/lib/format';
import { netSaleAmount } from '@/features/reporting/numericIntegrity';
import { loadDashboardSalesSnapshot, type DashboardSalesSnapshot, type RecordedDashboardBranch, type DashboardRecentSale } from '../services/dashboardSnapshot';
import { loadOutstandingBalances, loadPriorityIndicator, type PriorityIndicator, type PriorityScope } from '../services/priorityIndicators';
import { sharedReportCurrency } from '@/features/reporting/reportCurrency';
import { completeDashboardRows, dashboardNumber, sumDashboardRows, summarizeDashboardOpenOrders, type DashboardOpenOrderSummary } from '../services/dashboardCompleteness';
import { assessIncomeReadiness } from '@/features/reporting/incomeReadiness';
import { DashboardStandbyBar } from '../components/DashboardStandbyBar';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { DashboardBreakdown } from '../components/DashboardBreakdown';
import { Modal } from '@/components/Modal';
import { WorkspaceKpiGrid, WorkspaceKpiNumber } from '@/components/design/WorkspaceKpiMotion';
import { WorkspaceMeter, WorkspaceSparkline } from '@/components/design/WorkspaceIndicators';
import { addIsoDays, businessDateISO, reportDateRangeUtc } from '@/lib/businessTime';
import { REPORT_REGISTRY } from '@/features/reporting/reportRegistry';
import type { ReportType } from '@/features/reporting/reportFilters';
import { businessFinancialViewAllowed, businessReportAllowed } from '@/core/organizations/businessRuntime';
import { APP_ROUTES } from '@/core/navigation/routes';
import { PageHeader } from '@/components/PageHeader';

type Range = 'today' | 'week' | 'month' | 'year';
type AnalysisMetric = 'sales' | 'orders' | 'payments';
type StockAlert = { key: string; itemId: string; name: string; quantity: number; threshold: number };
type RawStockMaster = { id: string; branch_id: string | null; name: string; min_stock: number | null; is_active: boolean | null };
type RawStockBalance = { raw_material_id: string; branch_id: string | null; quantity: number | null };
type UnitStockMaster = { id: string; branch_id: string | null; name: string; min_stock: number | null; low_stock_threshold: number | null; is_active: boolean | null };
type UnitStockBatch = { unit_id: string; branch_id: string | null; quantity: number | null };
type Point = { label: string; sales: number; previous: number };
type PeriodFinance = { expenses: number | null; profit: number | null };
type ActiveOrderRow = { id: string; total: number | null };
type ActiveOrderItemRow = { id: string; order_id: string; quantity: number | null };

// Use separate, counted reads instead of depending on an implicit PostgREST
// relationship or silently accepting an embedded collection truncated by row limits.
async function readOpenOrderPages<T extends { id: string }>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; count: number | null; error: unknown }>,
): Promise<T[] | 'query' | 'incomplete'> {
  const rows: T[] = [];
  const ids = new Set<string>();
  let expected: number | null = null;
  const pageSize = 200;
  for (;;) {
    const result = await fetchPage(rows.length, rows.length + pageSize - 1);
    if (result.error) return 'query';
    if (!Array.isArray(result.data) || typeof result.count !== 'number'
      || !Number.isSafeInteger(result.count) || result.count < 0
      || (expected !== null && result.count !== expected)) return 'incomplete';
    expected = result.count;
    for (const row of result.data) {
      if (!row.id || ids.has(row.id)) return 'incomplete';
      ids.add(row.id);
      rows.push(row);
    }
    if (rows.length === expected) return rows;
    if (rows.length > expected || !result.data.length) return 'incomplete';
  }
}

async function loadOpenOrderSummary(branchIds: string[]): Promise<DashboardOpenOrderSummary> {
  const unavailable = (issue: 'query' | 'incomplete'): DashboardOpenOrderSummary =>
    ({ value: null, count: null, issue });
  const orders = await readOpenOrderPages<ActiveOrderRow>((from, to) => supabase.from('orders')
    .select('id,total', { count: 'exact' }).in('status', ['open', 'held'])
    .in('branch_id', branchIds).order('id').range(from, to));
  if (typeof orders === 'string') return unavailable(orders);
  const items: ActiveOrderItemRow[] = [];
  // Keep each IN filter bounded even when multiple branches have many checks.
  for (let start = 0; start < orders.length; start += 100) {
    const ids = orders.slice(start, start + 100).map(order => order.id);
    const chunk = await readOpenOrderPages<ActiveOrderItemRow>((from, to) => supabase.from('order_items')
      .select('id,order_id,quantity', { count: 'exact' }).in('order_id', ids)
      .order('id').range(from, to));
    if (typeof chunk === 'string') return unavailable(chunk);
    items.push(...chunk);
  }
  return summarizeDashboardOpenOrders(orders, items);
}
type DashboardOps = {
  purchases: number | null;
  expenses: number | null;
  businessRecords: number | null;
};
const UNAVAILABLE_OPS: DashboardOps = { purchases: null, expenses: null, businessRecords: null };
const UNAVAILABLE_FINANCE: PeriodFinance = { expenses: null, profit: null };

const rangeLabels: Record<Range, [string, string]> = {
  today: ['اليوم', 'Today'],
  week: ['7 أيام', '7 days'],
  month: ['الشهر', 'Month'],
  year: ['السنة', 'Year'],
};
const orderLabels: Record<string, [string, string]> = {
  dine_in: ['الصالة', 'Dine-in'], takeaway: ['تيك أواي', 'Takeaway'], delivery: ['دليفري', 'Delivery'],
  car: ['سيارة', 'Car'], quick: ['سريع', 'Quick'], other: ['أخرى', 'Other'],
  unlisted: ['أنواع أخرى غير مفصّلة', 'Other order types (not itemized)'],
};
const paymentLabels: Record<string, [string, string]> = {
  cash: ['نقدي', 'Cash'], card: ['بطاقة', 'Card'], visa: ['فيزا / ماستركارد', 'Visa / Mastercard'],
  bank: ['تحويل بنكي', 'Bank transfer'], instapay: ['InstaPay', 'InstaPay'], wallet: ['محفظة إلكترونية', 'Wallet'],
  split: ['مختلط غير موزع', 'Unallocated split'], other: ['أخرى', 'Other'],
};

const DashboardSalesChart = lazy(() =>
  import('../components/DashboardSalesChart').then((module) => ({
    default: module.DashboardSalesChart,
  })),
);



function buildStockAlerts(
  rawMasters: RawStockMaster[],
  rawBalances: RawStockBalance[],
  unitMasters: UnitStockMaster[],
  unitBatches: UnitStockBatch[],
  defaultThreshold: number,
): StockAlert[] {
  const rawQty = new Map<string, number>();
  rawBalances.forEach((row) => {
    const key = `${row.branch_id || ''}:${row.raw_material_id}`;
    rawQty.set(key, (rawQty.get(key) || 0) + Number(row.quantity || 0));
  });

  const unitQty = new Map<string, number>();
  unitBatches.forEach((row) => {
    const key = `${row.branch_id || ''}:${row.unit_id}`;
    unitQty.set(key, (unitQty.get(key) || 0) + Number(row.quantity || 0));
  });

  const rawAlerts = rawMasters
    .filter((row) => row.is_active !== false)
    .map((row) => {
      const key = `${row.branch_id || ''}:${row.id}`;
      return {
        key: `raw:${key}`,
        itemId: row.id,
        name: row.name,
        quantity: rawQty.get(key) || 0,
        threshold: Number(row.min_stock ?? defaultThreshold),
      };
    });

  const unitAlerts = unitMasters
    .filter((row) => row.is_active !== false)
    .map((row) => {
      const key = `${row.branch_id || ''}:${row.id}`;
      return {
        key: `unit:${key}`,
        itemId: row.id,
        name: row.name,
        quantity: unitQty.get(key) || 0,
        threshold: Number(row.low_stock_threshold ?? row.min_stock ?? defaultThreshold),
      };
    });

  return [...rawAlerts, ...unitAlerts]
    .filter((row) => row.quantity <= row.threshold)
    .sort((a, b) => a.quantity - b.quantity || a.name.localeCompare(b.name));
}

function periodWindow(range: Range, now = new Date()) {
  const today = businessDateISO(now);
  const [year, month, day] = today.split('-').map(Number);
  const dayKey = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d, 12)).toISOString().slice(0, 10);
  const start = range === 'today' ? today : range === 'week' ? addIsoDays(today, -6)
    : dayKey(year, range === 'month' ? month : 1, 1);
  const previousStart = range === 'today' ? addIsoDays(today, -1) : range === 'week' ? addIsoDays(start, -7)
    : range === 'month' ? dayKey(year, month - 1, 1) : dayKey(year - 1, 1, 1);
  const previousDay = range === 'today' || range === 'week' ? addIsoDays(start, -1)
    : range === 'month' ? dayKey(year, month - 1, Math.min(day, new Date(Date.UTC(year, month - 1, 0)).getUTCDate()))
    : dayKey(year - 1, month, Math.min(day, new Date(Date.UTC(year - 1, month, 0)).getUTCDate()));
  const previousRange = reportDateRangeUtc(previousStart, previousDay);
  const elapsedToday = now.getTime() - Date.parse(reportDateRangeUtc(today, today).startIso);
  const endOfPrevious = Date.parse(previousRange.endExclusiveIso) - 1;
  const previousDayStart = Date.parse(reportDateRangeUtc(previousDay, previousDay).startIso);
  return {
    start, today, now, previousStart, previousFrom: previousRange.startIso,
    previousTo: new Date(range === 'week' ? endOfPrevious : Math.min(endOfPrevious, previousDayStart + elapsedToday)).toISOString(),
  };
}

const formatOrderCount = (value: number) => value === 0 ? '0' : formatNumber(value, 0);

function Card({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <section className={`rounded-[22px] border border-ui-border bg-ui-surface p-3 sm:p-4 shadow-ui ${className}`}>{children}</section>;
}

function Empty({ ar }: { ar: boolean }) {
  return <div className="py-3 text-sm text-ui-subtle">{ar ? 'لا توجد بيانات فعلية للفترة المحددة' : 'No actual data for the selected period'}</div>;
}

function DataPending({ ar, loading }: { ar: boolean; loading?: boolean }) {
  return <p className="py-2 text-sm text-ui-subtle">{loading
    ? (ar ? 'جاري تحميل البيانات…' : 'Loading data…')
    : (ar ? 'البيانات غير مكتملة' : 'Data incomplete')}</p>;
}

function Metric({ testId, icon: Icon, title, value, format, previous, href, ar, detail, selected, onSelect, sparkValues, pending }: {
  testId: string; icon: typeof Wallet; title: string; value: number | null; format: (value: number) => string; previous?: number; href?: string; ar: boolean; detail?: ReactNode; selected?: boolean; onSelect?: () => void; sparkValues?: number[]; pending?: boolean;
}) {
  const change = value !== null && previous !== undefined && previous > 0 ? ((value - previous) / previous) * 100 : null;
  const positive = (change ?? 0) >= 0;
  const content = <>
    <div className="flex items-center justify-between gap-2">
      <div className="flex min-w-0 items-center gap-2.5">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-ui-primary-soft text-ui-primary">
          <Icon className="h-4 w-4" />
        </div>
        <p className="min-w-0 break-words text-[13px] font-semibold text-ui-muted">{title}</p>
      </div>
      {href && <ArrowUpRight className="h-4 w-4 shrink-0 text-ui-subtle transition group-hover:text-ui-primary" />}
    </div>
    <div className="mt-2.5 flex flex-wrap items-end justify-between gap-2">
      <p className="min-w-0 break-words text-[clamp(1rem,2.1vw,1.45rem)] font-bold leading-none tracking-[-0.025em] text-ui-text tabular-nums">{value === null ? (pending ? (ar ? 'جاري التحميل…' : 'Loading…') : (ar ? 'غير متاح' : 'Unavailable')) : <WorkspaceKpiNumber value={value} format={format} />}</p>
      {sparkValues && sparkValues.some((v) => v > 0) && (
        <WorkspaceSparkline values={sparkValues.slice(-12)} tone={positive ? 'primary' : 'danger'} width={68} height={22} />
      )}
    </div>
    {detail && <div className="mt-2 text-xs font-semibold text-ui-muted">{detail}</div>}
    {value !== null && previous !== undefined && <div className="mt-auto flex flex-wrap items-center gap-2 pt-2 text-xs">
      {change === null ? <span className="text-ui-subtle">—</span> : (
        <span className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-bold ${positive ? 'bg-ui-success-soft text-ui-success' : 'bg-ui-danger-soft text-ui-danger'}`}>
          {positive ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />}{formatPercent(Math.abs(change), 1)}
        </span>
      )}
      <span className="text-ui-subtle">{ar ? 'مقارنة بالفترة السابقة' : 'vs previous period'}</span>
    </div>}
  </>;
  const className = `flex h-full min-w-0 flex-col overflow-hidden rounded-[22px] border border-ui-border bg-ui-surface p-3 sm:p-4 shadow-ui transition-all ${href ? 'group hover:-translate-y-0.5 hover:shadow-ui-lg' : ''}`;
  if (onSelect) return (
    <button type="button" data-testid={testId} aria-pressed={selected} onClick={onSelect}
      className={`${className} text-start transition-colors hover:border-ui-primary/50 focus-visible:outline-2 focus-visible:outline-ui-ring ${selected ? 'border-ui-primary ring-2 ring-ui-primary/25' : ''}`}>
      {content}
    </button>
  );
  if (!href) return <div data-testid={testId} className={className}>{content}</div>;
  return <Link data-testid={testId} to={href} className={className}>{content}</Link>;
}

function usePriorityValue(kind: PriorityScope, enabled: boolean, branchIds: string[], currency: string | null, from: string, to: string, refresh: number, actorScope: string) {
  const key = JSON.stringify([actorScope, enabled, branchIds, currency, from, to]);
  const [result, setResult] = useState<{ key: string; refresh: number; data: PriorityIndicator }>();
  useEffect(() => {
    if (!enabled || !currency || !branchIds.length) return;
    let active = true;
    void loadPriorityIndicator(kind, branchIds, from, to)
      .then(data => { if (active) setResult({ key, refresh, data }); })
      .catch(() => { if (active) setResult({ key, refresh, data: { value: null, incomplete: true } }); });
    return () => { active = false; };
  }, [kind, key, enabled, currency, branchIds, from, to, refresh]);
  const scoped = result?.key === key ? result : null;
  return { ...(scoped?.data ?? { value: null, incomplete: false }), pending: enabled && !!currency && branchIds.length > 0 && scoped?.refresh !== refresh };
}

export function DashboardDataPage() {
  const { lang } = useLanguage();
  const { user } = useAuth();
  const can = useCan();
  const history = useHistoryAccess();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const readBranchIds = useMemo(
    () => branchScope.selectedBranchIds.length ? branchScope.selectedBranchIds : (branchFilter ? [branchFilter] : []),
    [branchScope.selectedBranchIds, branchFilter],
  );
  const { effectiveSettings, loading: settingsLoading } = useSettings();
  const { branches, loading: branchMetadataLoading } = useBranches();
  const { organizationId, organizationName, runtime, canAccessModule, canAccessPath } = useOrganizationModules();
  const ar = lang === 'ar';
  const dashboardSections = runtime.dashboard.sections;
  const canCreateSale = can('pos.view') && can('pos.order.create') && canAccessModule('pos') && canAccessPath(APP_ROUTES.pos);
  const canViewPos = can('pos.view') && canAccessModule('pos') && dashboardSections.has('orders');
  const canViewSales = (can('sales.view') || can('reports.view'))
    && dashboardSections.has('sales')
    && (canAccessModule('pos') || runtime.capabilities.has('service_sales'));
  const canViewReports = can('reports.view') && canAccessModule('reports');
  const canViewInventory = can('inventory.view') && canAccessModule('inventory') && dashboardSections.has('inventory');
  const canViewFloorPlan = can('floor_plan.view') && canAccessPath(APP_ROUTES.floorPlan);
  const canViewPurchases = can('purchases.view') && canAccessModule('purchases') && dashboardSections.has('purchases');
  const canViewExpenses = can('expenses.view') && canAccessModule('expenses') && dashboardSections.has('expenses');
  const canViewKds = can('pos.kds_view') && canAccessPath(APP_ROUTES.kitchenDisplay);
  const canViewFinancial = can('reports.financial') && canAccessModule('accounting') && dashboardSections.has('finance');
  const canViewBusinessRecords = can('customers.view') && dashboardSections.has('business_records') && runtime.recordTypes.length > 0;
  const quickActionPermitted = (route: string): boolean => {
    if (route === APP_ROUTES.pos) return can('pos.view');
    if (route === APP_ROUTES.floorPlan) return canViewFloorPlan;
    if (route === APP_ROUTES.kitchenDisplay) return canViewKds;
    if (route === APP_ROUTES.purchases) return canViewPurchases;
    if (route === APP_ROUTES.products) return can('products.view');
    if (route === APP_ROUTES.customers) return can('customers.view');
    if (route === APP_ROUTES.accounts) return can('accounts.view') && canAccessModule('accounting');
    if (route === APP_ROUTES.sales) return can('sales.view');
    if (route === APP_ROUTES.inventory) return can('inventory.view');
    return true;
  };
  const visibleQuickActions = runtime.dashboard.quickActions.filter((action) =>
    (!action.module || canAccessModule(action.module))
    && (!action.capability || runtime.capabilities.has(action.capability))
    && canAccessPath(action.route)
    && quickActionPermitted(action.route)
    && !(canCreateSale && action.route === APP_ROUTES.pos),
  );
  const { state: navigationState } = useLocation();
  const [hideFirstBranchSetup, setHideFirstBranchSetup] = useState(false);
  const setupLinks = [
    { route: APP_ROUTES.branches, allowed: can('branches.manage'), ar: 'راجع بيانات الفرع', en: 'Review branch details' },
    { route: APP_ROUTES.warehouses, allowed: can('warehouses.view'), ar: 'راجع المخازن', en: 'Review warehouses' },
    { route: APP_ROUTES.products, allowed: can('products.view'), ar: 'افتح كتالوج الأصناف', en: 'Open the product catalog' },
    { route: APP_ROUTES.pos, allowed: canCreateSale, ar: 'افتح نقطة البيع والوردية', en: 'Open POS and shift controls' },
  ].filter(link => link.allowed && canAccessPath(link.route));
  const [params, setParams] = useSearchParams();
  const requestedRange = params.get('range');
  const range = (Object.keys(rangeLabels) as Range[]).find((key) => key === requestedRange)
    ?? (history.unlimited ? 'month' : 'week');
  const requestedMetric = params.get('metric');
  const metric: AnalysisMetric = requestedMetric === 'orders' || requestedMetric === 'payments' ? requestedMetric : 'sales';
  const compare = params.get('compare') === '1';
  const groupByWeek = range === 'month' && params.get('group') === 'week';
  const [expanded, setExpanded] = useState(false);
  const requestId = useRef(0);
  const updateView = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next);
  };
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [salesError, setSalesError] = useState<{ scope: string; message: string } | null>(null);
  const [salesRequest, setSalesRequest] = useState<{ scope: string; pending: boolean }>();
  const [loadedSnapshot, setLoadedSnapshot] = useState<{ scope: string; value: DashboardSalesSnapshot } | null>(null);
  const [recordedBranches, setRecordedBranches] = useState<{ scope: string; values: RecordedDashboardBranch[] }>();
  const [recordedSales, setRecordedSales] = useState<{ scope: string; values: DashboardRecentSale[] }>();
  const period = periodWindow(range);
  const dates = history.clampRange(period.start, period.today);
  const { from: financialFrom, to: financialTo } = dates;
  const currencyScope = JSON.stringify(readBranchIds.map(id => [id, effectiveSettings(id)?.currency ?? null]));
  const actorScope = JSON.stringify([user?.id ?? null, organizationId, branchScope.scopeKey, branchFilter, readBranchIds]);
  const salesScope = JSON.stringify([actorScope, canViewSales, range, financialFrom, financialTo, currencyScope]);
  const snapshot = canViewSales && loadedSnapshot?.scope === salesScope ? loadedSnapshot.value : null;
  const salesAvailable = snapshot !== null;
  const error = salesError?.scope === salesScope ? salesError.message : null;
  const waitingForBranch = !!branchScope.loading && readBranchIds.length === 0;
  const salesPending = canViewSales && (waitingForBranch || (readBranchIds.length > 0 && (salesRequest?.scope !== salesScope || salesRequest.pending)));
  const [priorityRefresh, setPriorityRefresh] = useState(0);
  const settings = effectiveSettings(branchFilter);
  const inventoryScope = JSON.stringify([actorScope, canViewInventory, settings?.low_stock_threshold ?? null]);
  const [stockAlertsResult, setStockAlertsResult] = useState<{ scope: string; refresh: number; count: number | null; alerts: StockAlert[] }>();
  const scopedStockAlerts = stockAlertsResult?.scope === inventoryScope ? stockAlertsResult : null;
  const inventoryPending = canViewInventory && (waitingForBranch || (readBranchIds.length > 0 && scopedStockAlerts?.refresh !== priorityRefresh));
  const financeScope = JSON.stringify([actorScope, canViewFinancial, financialFrom, financialTo, currencyScope]);
  const [financeResult, setFinanceResult] = useState<{ scope: string; refresh: number; values: PeriodFinance }>();
  const scopedFinance = financeResult?.scope === financeScope ? financeResult : null;
  const finance = scopedFinance?.values ?? UNAVAILABLE_FINANCE;
  const financePending = canViewFinancial && (waitingForBranch || !!branchMetadataLoading || (readBranchIds.length > 0 && scopedFinance?.refresh !== priorityRefresh));
  const opsScope = JSON.stringify([actorScope, financialFrom, financialTo, currencyScope, canViewPurchases, canViewExpenses, canViewBusinessRecords]);
  const [opsResult, setOpsResult] = useState<Partial<Record<keyof DashboardOps, { scope: string; refresh: number; value: number | null }>>>({});
  const currentOps = (key: keyof DashboardOps) => opsResult[key]?.scope === opsScope ? opsResult[key] : undefined;
  const ops: DashboardOps = { ...UNAVAILABLE_OPS, purchases: currentOps('purchases')?.value ?? null, expenses: currentOps('expenses')?.value ?? null, businessRecords: currentOps('businessRecords')?.value ?? null };
  const opsPending = (key: keyof DashboardOps) => waitingForBranch || (readBranchIds.length > 0 && currentOps(key)?.refresh !== priorityRefresh);
  const openOrderScope = JSON.stringify([actorScope, canViewPos, currencyScope]);
  const [openOrderResult, setOpenOrderResult] = useState<{ scope: string; refresh: number; summary: DashboardOpenOrderSummary }>();
  const [openOrderRequest, setOpenOrderRequest] = useState<{ scope: string; refresh: number } | null>(null);
  const scopedOpenOrder = openOrderResult?.scope === openOrderScope ? openOrderResult : null;
  const openOrderSummary = scopedOpenOrder?.summary ?? null;
  const openOrderValue = openOrderSummary?.value ?? null;
  const supportsConsumption = canViewReports && can('reports.costing')
    && businessReportAllowed(runtime, 'raw_material_consumption', 'inventory');
  const supportsStock = canViewInventory && can('reports.costing') && canAccessPath(APP_ROUTES.stockBalances);
  const supportsCredit = canViewFinancial && businessFinancialViewAllowed(runtime, 'ar_aging');
  const supportsPayables = canViewFinancial && businessFinancialViewAllowed(runtime, 'ap_aging');
  const scopedCurrencies = (JSON.parse(currencyScope) as [string, string | null][]).map(([, currency]) => currency);
  const priorityCurrency = sharedReportCurrency(scopedCurrencies);
  const currencyPending = !!settingsLoading && !priorityCurrency && scopedCurrencies.some(currency => !currency) && new Set(scopedCurrencies.filter(Boolean)).size <= 1;
  const moneyPending = (requestPending: boolean) => waitingForBranch || (Boolean(priorityCurrency) && requestPending) || currencyPending;
  const asOf = businessDateISO(new Date());
  const consumption = usePriorityValue('consumption', supportsConsumption, readBranchIds, priorityCurrency, financialFrom, financialTo, priorityRefresh, actorScope);
  const stockValue = usePriorityValue('stock', supportsStock, readBranchIds, priorityCurrency, asOf, asOf, priorityRefresh, actorScope);
  const balanceScope = JSON.stringify([actorScope, supportsCredit, supportsPayables, priorityCurrency, asOf]);
  const [balanceResult, setBalanceResult] = useState<{ scope: string; refresh: number; data: Awaited<ReturnType<typeof loadOutstandingBalances>> }>();
  useEffect(() => {
    if ((!supportsCredit && !supportsPayables) || !priorityCurrency || !readBranchIds.length) return;
    let active = true;
    void loadOutstandingBalances(readBranchIds, asOf)
      .then(data => { if (active) setBalanceResult({ scope: balanceScope, refresh: priorityRefresh, data }); })
      .catch(() => { if (active) setBalanceResult({ scope: balanceScope, refresh: priorityRefresh, data: { credit: { value: null, incomplete: true }, payables: { value: null, incomplete: true } } }); });
    return () => { active = false; };
  }, [balanceScope, supportsCredit, supportsPayables, priorityCurrency, readBranchIds, asOf, priorityRefresh]);
  const scopedBalance = balanceResult?.scope === balanceScope ? balanceResult : null;
  const balance = scopedBalance?.data ?? null;
  const balancePending = waitingForBranch || (Boolean(priorityCurrency) && readBranchIds.length > 0 && scopedBalance?.refresh !== priorityRefresh);
  const credit = balance?.credit ?? { value: null, incomplete: false };
  const payables = balance?.payables ?? { value: null, incomplete: false };

  const money = useCallback((value: number) => formatFinancialCurrency(value, priorityCurrency || 'EGP', lang), [priorityCurrency, lang]);

  const load = useCallback(async () => {
    const id = ++requestId.current;
    setSalesError(null);
    setRecordedBranches(undefined);
    setRecordedSales(undefined);
    if (!canViewSales) {
      setSalesRequest({ scope: salesScope, pending: false });
      setLoadedSnapshot(null);
      setLoading(false);
      setRefreshing(false);
      return;
    }
    setSalesRequest({ scope: salesScope, pending: true });
    if (waitingForBranch) return;
    setRefreshing(true);
    const window = periodWindow(range);
    try {
      const { startIso, endExclusiveIso } = reportDateRangeUtc(financialFrom, financialTo);
      if (!readBranchIds.length) throw new Error('DASHBOARD_BRANCH_SCOPE_MISSING');
      const boundedSnapshot = await loadDashboardSalesSnapshot({
        branchId: branchFilter || null,
        branchIds: readBranchIds,
        currentFrom: startIso,
        currentTo: new Date(Math.min(window.now.getTime(), Date.parse(endExclusiveIso) - 1)).toISOString(),
        previousFrom: window.previousFrom,
        previousTo: window.previousTo,
        granularity: range === 'today' ? 'hour' : range === 'year' ? 'month' : 'day',
        timezone: 'Africa/Cairo',
        onRecordedSales: values => {
          if (requestId.current === id) setRecordedSales(previous => {
            const merged = new Map((previous?.scope === salesScope ? previous.values : []).map(sale => [sale.id, sale]));
            values.forEach(sale => merged.set(sale.id, sale));
            return { scope: salesScope, values: [...merged.values()] };
          });
        },
        onRecordedBranches: values => {
          if (requestId.current === id) setRecordedBranches({ scope: salesScope, values });
        },
      });
      if (!boundedSnapshot) throw new Error('DASHBOARD_SNAPSHOT_UNAVAILABLE');
      if (requestId.current === id) setLoadedSnapshot({ scope: salesScope, value: boundedSnapshot });
    } catch {
      if (requestId.current !== id) return;
      setLoadedSnapshot(null);
      setSalesError({ scope: salesScope, message: ar ? 'لم تكتمل بيانات المبيعات لكل الفروع والفترة المحددة. الأرقام المتاحة لا تشمل البيانات الناقصة.' : 'Sales completeness could not be confirmed for the selected branches and period. Available figures exclude missing data.' });
    } finally {
      if (requestId.current === id) {
        setSalesRequest({ scope: salesScope, pending: false });
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [ar, branchFilter, range, canViewSales, readBranchIds, salesScope, financialFrom, financialTo, waitingForBranch]);

  useEffect(() => {
    setLoading(true);
    void load();
    return () => { requestId.current += 1; };
  }, [load]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!canViewInventory || !readBranchIds.length) return;
      const results = await Promise.all([
        supabase.from('raw_materials').select('id,branch_id,name,min_stock,is_active', { count: 'exact' }).eq('is_active', true).in('branch_id', readBranchIds),
        supabase.from('raw_material_inventory').select('raw_material_id,branch_id,quantity', { count: 'exact' }).in('branch_id', readBranchIds),
        supabase.from('inventory_units').select('id,branch_id,name,min_stock,low_stock_threshold,is_active', { count: 'exact' }).eq('is_active', true).in('branch_id', readBranchIds),
        supabase.from('inventory_unit_batches').select('unit_id,branch_id,quantity', { count: 'exact' }).in('branch_id', readBranchIds),
      ]);
      if (cancelled) return;
      const [rawMasters, rawBalances, unitMasters, unitBatches] = results.map(result =>
        completeDashboardRows(result as { count?: number | null; data: unknown[] | null; error?: unknown }));
      const stockComplete = rawMasters && unitMasters && rawBalances && unitBatches
        && (rawBalances as RawStockBalance[]).every(row => dashboardNumber(row.quantity) !== null)
        && (unitBatches as UnitStockBatch[]).every(row => dashboardNumber(row.quantity) !== null);
      const alerts = stockComplete ? buildStockAlerts(
        rawMasters as RawStockMaster[], rawBalances as RawStockBalance[],
        unitMasters as UnitStockMaster[], unitBatches as UnitStockBatch[],
        Number(settings?.low_stock_threshold ?? 5),
      ) : [];
      setStockAlertsResult({ scope: inventoryScope, refresh: priorityRefresh, count: stockComplete ? alerts.length : null, alerts });
    })().catch(() => {
      if (!cancelled) setStockAlertsResult({ scope: inventoryScope, refresh: priorityRefresh, count: null, alerts: [] });
    });
    return () => { cancelled = true; };
  }, [readBranchIds, settings?.low_stock_threshold, canViewInventory, inventoryScope, priorityRefresh]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!canViewFinancial || !readBranchIds.length || branchMetadataLoading) return;
      const currencies = new Map<string, string | null>(JSON.parse(currencyScope));
      const selectedBranchSet = new Set(readBranchIds);
      const targetBranches = branches.filter((branch) => selectedBranchSet.has(branch.id));
      const statements = canViewFinancial
        ? await Promise.allSettled(targetBranches.map((branch) => reporting.getIncomeStatement({ p_branch_id: branch.id, p_from_date: financialFrom, p_to_date: financialTo })))
        : [];
      if (cancelled) return;
      const readiness = canViewFinancial && targetBranches.length === selectedBranchSet.size
        ? assessIncomeReadiness(targetBranches.map((branch, index) => {
            const response = statements[index];
            const result = response?.status === 'fulfilled' ? response.value : null;
            return {
              branchId: branch.id, branchName: branch.name, currency: currencies.get(branch.id) ?? null,
              report: result?.data, fetchFailed: !result || Boolean(result.error) || (result.data as { success?: boolean } | null)?.success === false,
            };
          }))
        : null;
      setFinanceResult({ scope: financeScope, refresh: priorityRefresh, values: { expenses: readiness?.total?.expenses ?? null, profit: readiness?.total?.net_income ?? null } });
    })().catch(() => {
      if (!cancelled) setFinanceResult({ scope: financeScope, refresh: priorityRefresh, values: UNAVAILABLE_FINANCE });
    });
    return () => { cancelled = true; };
  }, [readBranchIds, branches, canViewFinancial, financeScope, currencyScope, financialFrom, financialTo, priorityRefresh, branchMetadataLoading]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      if (!readBranchIds.length) return;
      const { startIso: fromIso, endExclusiveIso: toIso } = reportDateRangeUtc(financialFrom, financialTo);

      const purchasePromise = canViewPurchases
        ? (() => {
            let q = supabase.from('purchases').select('total,returned_amount,branch_id,created_at', { count: 'exact' }).gte('created_at', fromIso).lt('created_at', toIso);
            if (readBranchIds.length) q = q.in('branch_id', readBranchIds);
            return q;
          })()
        : Promise.resolve({ data: [], error: null });

      const expensePromise = canViewExpenses
        ? (() => {
            let q = supabase.from('expenses').select('amount,branch_id,expense_date,status', { count: 'exact' }).gte('expense_date', financialFrom).lte('expense_date', financialTo).neq('status', 'voided');
            if (readBranchIds.length) q = q.in('branch_id', readBranchIds);
            return q;
          })()
        : Promise.resolve({ data: [], error: null });

      const businessRecordsPromise = canViewBusinessRecords && organizationId
        ? (() => {
            let q = supabase
              .from('business_records')
              .select('id', { count: 'exact', head: true })
              .eq('organization_id', organizationId)
              .gte('created_at', fromIso).lt('created_at', toIso)
              .neq('status', 'cancelled');
            if (readBranchIds.length) q = q.in('branch_id', readBranchIds);
            return q;
          })()
        : Promise.resolve({ count: 0, data: [], error: null });

      const settle = (key: keyof DashboardOps, value: number | null) => {
        if (!cancelled) setOpsResult(previous => cancelled ? previous : ({ ...previous, [key]: { scope: opsScope, refresh: priorityRefresh, value } }));
      };
      // The three unrelated reads settle independently: a settled failure is
      // never masked by another metric's still-pending request.
      await Promise.all([
        Promise.resolve(purchasePromise).then(purchasesRes => settle('purchases',
          sumDashboardRows(completeDashboardRows(purchasesRes), row => {
            const total = dashboardNumber(row.total);
            const returned = row.returned_amount === null ? 0 : dashboardNumber(row.returned_amount);
            return total === null || returned === null ? null : Math.max(0, total - returned);
          })), () => settle('purchases', null)),
        Promise.resolve(expensePromise).then(expensesRes => settle('expenses',
          sumDashboardRows(completeDashboardRows(expensesRes), row => dashboardNumber(row.amount))),
        () => settle('expenses', null)),
        Promise.resolve(businessRecordsPromise).then(businessRecordsRes => settle('businessRecords',
          !organizationId || businessRecordsRes.error ? null : dashboardNumber(businessRecordsRes.count)),
        () => settle('businessRecords', null)),
      ]);
    })().catch(() => {
      if (!cancelled) {
        setOpsResult(previous => {
          if (cancelled) return previous;
          const result = { ...previous };
          for (const key of ['purchases', 'expenses', 'businessRecords'] as const) {
            if (result[key]?.scope !== opsScope || result[key]?.refresh !== priorityRefresh) result[key] = { scope: opsScope, refresh: priorityRefresh, value: null };
          }
          return result;
        });
      }
    });

    return () => { cancelled = true; };
  }, [opsScope, financialFrom, financialTo, canViewPurchases, canViewExpenses, canViewBusinessRecords, organizationId, readBranchIds, priorityRefresh]);

  useEffect(() => {
    if (!canViewPos || !readBranchIds.length) return;
    let cancelled = false;
    let busy = false;
    const refreshOpenOrders = async () => {
      if (cancelled || busy || document.hidden) return;
      busy = true;
      setOpenOrderRequest({ scope: openOrderScope, refresh: priorityRefresh });
      try {
        const summary = await loadOpenOrderSummary(readBranchIds);
        if (!cancelled) setOpenOrderResult({ scope: openOrderScope, refresh: priorityRefresh, summary });
      } catch {
        if (!cancelled) setOpenOrderResult({ scope: openOrderScope, refresh: priorityRefresh, summary: { value: null, count: null, issue: 'query' } });
      } finally {
        busy = false;
        if (!cancelled) setOpenOrderRequest(null);
      }
    };
    const refresh = () => { void refreshOpenOrders(); };
    refresh();
    // Only refresh this live KPI, not the full historical dashboard.
    const timer = window.setInterval(refresh, 30_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [openOrderScope, canViewPos, readBranchIds, priorityRefresh]);

  // Internal arithmetic defaults never replace an unverified displayed value.
  const emptySummary = { orders: 0, sales: 0, payments: 0, returns: 0, discounts: 0 };
  const current = snapshot?.current ?? emptySummary;
  const previous = snapshot?.previous ?? emptySummary;
  const paymentRows = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { method, total } of snapshot?.paymentMethods ?? []) {
      totals.set(method, (totals.get(method) ?? 0) + total);
    }
    return [...totals].sort((a, b) => b[1] - a[1]);
  }, [snapshot]);
  const orderRows = (snapshot?.orderTypes ?? []).map((row) => [row.key, row.count] as const);
  const partial = canViewSales && !salesAvailable && recordedBranches?.scope === salesScope ? recordedBranches.values : [];
  // Currency is checked against the selected scope, not just the branches that replied.
  const metricValue = (key: keyof typeof current, monetary = true) => {
    if (monetary && !priorityCurrency) return null;
    return snapshot?.current[key] ?? (partial.length > 0
      ? partial.reduce((sum, branch) => sum + branch.snapshot.current[key], 0) : null);
  };
  const subtotalNotice = !salesAvailable && partial.length > 0
    ? (ar ? `إجمالي المتاح: ${partial.length} من ${readBranchIds.length} فروع`
      : `Available subtotal: ${partial.length} of ${readBranchIds.length} branches`)
    : undefined;
  const byBranchProducts = snapshot?.topProductsByBranch ?? partial.map(({ branchId, snapshot }) => ({ branchId, products: snapshot.topProducts }));
  const branchName = (id: string) => {
    const branch = branches.find(item => item.id === id);
    return (ar ? branch?.name : branch?.name_en || branch?.name) || (ar ? 'فرع غير مسمّى' : 'Unnamed branch');
  };
  const productRows = (snapshot?.topProducts ?? []).map((row) => [row.name, row.quantity] as const);
  const branchAmount = (amount: number, id: string | null) => {
    const currency = id ? effectiveSettings(id)?.currency : null;
    return currency ? formatFinancialCurrency(amount, currency, lang)
      : `${formatNumber(amount, 2)} (${ar ? 'العملة غير محددة' : 'currency unknown'})`;
  };
  const branchRows = (snapshot?.branches ?? partial.map(({ branchId, snapshot }) => ({ branchId, ...snapshot.current })))
    .map(row => [row.branchId, { orders: row.orders, sales: row.sales }] as const);
  const lowStock = scopedStockAlerts?.alerts.slice(0, 5) ?? [];

  const chart = useMemo<Point[]>(() => {
    const effectiveRange: Range = range;
    const window = periodWindow(effectiveRange);
    const currentMap = new Map<string, number>();
    const previousMap = new Map<string, number>();
    const snapshotKey = (bucket: string) => effectiveRange === 'today'
      ? String(Number(bucket.slice(11, 13)))
      : effectiveRange === 'year'
        ? String(Math.max(0, Number(bucket.slice(5, 7)) - 1))
        : bucket.slice(0, 10);
    snapshot?.currentSeries.forEach((row) => currentMap.set(snapshotKey(row.bucket), row.sales));
    snapshot?.previousSeries.forEach((row) => previousMap.set(snapshotKey(row.bucket), row.sales));
    if (effectiveRange === 'today') return Array.from({ length: 24 }, (_, hour) => ({ label: `${String(hour).padStart(2, '0')}:00`, sales: currentMap.get(String(hour)) || 0, previous: previousMap.get(String(hour)) || 0 }));
    if (effectiveRange === 'year') return Array.from({ length: 12 }, (_, month) => ({ label: new Date(Date.UTC(Number(window.start.slice(0,4)), month, 1, 12)).toLocaleDateString(ar ? 'ar-EG' : 'en-US', { month: 'short', timeZone: 'Africa/Cairo' }), sales: currentMap.get(String(month)) || 0, previous: previousMap.get(String(month)) || 0 }));
    const dayCount = Math.max(0, Math.floor((Date.parse(financialTo) - Date.parse(financialFrom)) / 86_400_000) + 1);
    const previousOffset = Math.max(0, Math.round((Date.parse(financialFrom) - Date.parse(window.start)) / 86_400_000));
    return Array.from({ length: dayCount }, (_, index) => {
      const dateKey = addIsoDays(financialFrom, index);
      const previousDate = addIsoDays(window.previousStart, index + previousOffset);
      return { label: new Date(`${dateKey}T12:00:00Z`).toLocaleDateString(ar ? 'ar-EG' : 'en-US', { day: 'numeric', month: 'short', timeZone: 'Africa/Cairo' }), sales: currentMap.get(dateKey) || 0, previous: previousMap.get(previousDate) || 0 };
    });
  }, [ar, range, snapshot, financialFrom, financialTo]);

  const displayedChart = useMemo(() => {
    if (!groupByWeek) return chart;
    const points: Point[] = [];
    for (let start = 0; start < chart.length; start += 7) {
      const week = chart.slice(start, start + 7);
      points.push({
        label: `${week[0].label} – ${week[week.length - 1].label}`,
        sales: week.reduce((total, point) => total + point.sales, 0),
        previous: week.reduce((total, point) => total + point.previous, 0),
      });
    }
    return points;
  }, [chart, groupByWeek]);

  const recent = snapshot?.recentSales ?? (canViewSales && recordedSales?.scope === salesScope ? [...recordedSales.values] : [])
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 10);

  const canCompare = history.unlimited;
  const reportLink = (type: ReportType, orderType?: string) => {
    const report = REPORT_REGISTRY.find((entry) => entry.key === type);
    if (!canViewReports || !canAccessPath(APP_ROUTES.reportView) || !report
      || !report.permissions.every((permission) => can(permission as Permission))
      || !businessReportAllowed(runtime, type, report.category)) return undefined;
    return `${APP_ROUTES.reportView}?${new URLSearchParams({ type, from: dates.from, to: dates.to, ...(orderType ? { order_type: orderType } : {}) }).toString()}`;
  };
  const incomeDetail = canViewFinancial && canAccessPath(APP_ROUTES.reportView) && businessFinancialViewAllowed(runtime, 'income')
    ? `${APP_ROUTES.reportView}?${new URLSearchParams({ section: 'financial', view: 'income', from: financialFrom, to: financialTo })}`
    : undefined;
  const priorityMoney = (value: number) => formatFinancialCurrency(value, priorityCurrency || 'EGP', lang);
  const priorityDetail = (state: PriorityIndicator, label: string) => !priorityCurrency
    ? (currencyPending || waitingForBranch ? (ar ? 'جاري تحميل الإعدادات…' : 'Loading settings…') : (ar ? 'عملة واحدة مطلوبة لعرض الإجمالي' : 'One known currency required'))
    : state.incomplete
      ? (state.value === null ? (ar ? 'تعذّر التحقق من المصدر' : 'Source could not be verified')
        : (ar ? 'إجمالي البيانات المتاحة فقط' : 'Available data subtotal only'))
      : label;
  const consumptionDetail = canAccessPath(APP_ROUTES.consumptionReport)
    ? `${APP_ROUTES.consumptionReport}?${new URLSearchParams({ type: 'recorded_raw_consumption', from: financialFrom, to: financialTo, autorun: '1' })}` : undefined;
  const creditReport = canAccessPath(APP_ROUTES.reportView)
    ? `${APP_ROUTES.reportView}?${new URLSearchParams({ section: 'financial', view: 'aging_summary', from: asOf, to: asOf })}` : undefined;
  const payablesDetail = canAccessPath(APP_ROUTES.reportView)
    ? `${APP_ROUTES.reportView}?${new URLSearchParams({ section: 'financial', view: 'ap_aging', from: asOf, to: asOf })}` : undefined;
  const stockDetail = canAccessPath(APP_ROUTES.lowStockAlerts) ? APP_ROUTES.lowStockAlerts
    : canAccessPath(APP_ROUTES.inventory) ? APP_ROUTES.inventory : undefined;
  const analysis = {
    sales: { title: ar ? 'حركة صافي المبيعات' : 'Net sales performance', href: reportLink('sales') },
    orders: { title: ar ? 'الطلبات حسب النوع' : 'Orders by type', href: reportLink('detailed_invoices') },
    payments: { title: ar ? 'صافي المدفوعات حسب الطريقة' : 'Net payments by method', href: reportLink('sales_by_payment') },
  }[metric];
  const orderBreakdown = orderRows.map(([key, value]) => ({
    key, label: orderLabels[key]?.[ar ? 0 : 1] || key, value,
    href: key === 'other' || key === 'unlisted' ? undefined : reportLink('detailed_invoices', key),
  }));
  const paymentBreakdown = paymentRows.map(([key, value]) => ({ key, label: paymentLabels[key]?.[ar ? 0 : 1] || key, value }));
  const hasChart = Boolean(priorityCurrency) && (current.orders > 0 || (compare && canCompare && previous.orders > 0));
  const showAnalysisBesideOrders = salesAvailable && (metric === 'sales' ? hasChart
    : metric === 'orders' ? orderBreakdown.length >= 3 : Boolean(priorityCurrency) && paymentBreakdown.length >= 3);
  const collectionRatio = current.sales > 0 ? Math.min(100, Math.max(0, (current.payments / current.sales) * 100)) : 0;
  const showBranchHighlights = can('branches.manage') && branchRows.length > 0;
  const maxBranchSales = showBranchHighlights ? Math.max(1, ...branchRows.map(([, row]) => row.sales)) : 1;
  const currencyNotice = ar ? 'لا يمكن جمع مبالغ فروع بعملات مختلفة أو غير محددة.' : 'Amounts cannot be combined across missing or different currencies.';
  const openOrderPending = waitingForBranch || (readBranchIds.length > 0 && (scopedOpenOrder?.refresh !== priorityRefresh
    || (openOrderRequest?.scope === openOrderScope && openOrderRequest.refresh === priorityRefresh)));
  const openOrderDetail = waitingForBranch ? (ar ? 'جاري جلب الطلبات المفتوحة…' : 'Fetching open orders…')
    : !readBranchIds.length ? (ar ? 'اختر فرعًا لعرض الطلبات' : 'Select a branch to view orders')
    : openOrderPending ? (ar ? 'جاري جلب الطلبات المفتوحة…' : 'Fetching open orders…')
    : openOrderSummary?.issue === 'query' ? (ar ? 'تعذر جلب الطلبات؛ تحقق من الاتصال والصلاحيات' : 'Unable to fetch orders; check connection and access')
    : openOrderSummary?.issue === 'incomplete' ? (ar ? 'بيانات الطلبات غير مكتملة؛ أعد التحديث' : 'Order data incomplete; refresh')
    : openOrderSummary?.issue === 'invalid' ? (ar ? 'توجد قيم طلبات أو كميات غير صالحة' : 'Some order totals or quantities are invalid')
    : !priorityCurrency ? currencyNotice : undefined;
  const renderAnalysis = (large: boolean) => metric !== 'orders' && !priorityCurrency
    ? (currencyPending || waitingForBranch ? <DataPending ar={ar} loading /> : <p className="py-2 text-sm text-ui-subtle">{currencyNotice}</p>)
    : !salesAvailable ? <DataPending ar={ar} loading={salesPending} /> : metric === 'sales' ? (
    hasChart ? (
      <div className={`min-w-0 text-ui-primary ${large ? 'h-[min(55vh,24rem)]' : 'h-[clamp(11.5rem,25vh,16rem)]'}`} dir="ltr">
        <Suspense fallback={<div className="flex h-full items-center justify-center"><RefreshCw className="h-5 w-5 animate-spin" /></div>}>
          <DashboardSalesChart data={displayedChart} formatValue={money} compare={compare && canCompare}
            labels={{ current: ar ? 'الفترة الحالية' : 'Current period', previous: ar ? 'الفترة السابقة' : 'Previous period' }} />
        </Suspense>
      </div>
    ) : <Empty ar={ar} />
  ) : (
    <div className="mt-2">
      {(metric === 'orders' ? orderBreakdown.length : paymentBreakdown.length) ? (
        <DashboardBreakdown rows={metric === 'orders' ? orderBreakdown : paymentBreakdown}
          formatValue={metric === 'orders' ? (value) => formatNumber(value, 0) : money} />
      ) : <Empty ar={ar} />}
    </div>
  );

  return <div dir={ar ? 'rtl' : 'ltr'} className="w-full min-w-0 bg-transparent" data-testid="dashboard-surface"><div className="w-full min-w-0 space-y-3">
    {navigationState?.showFirstBranchSetup && !hideFirstBranchSetup && setupLinks.length > 0 && (
      <section aria-labelledby="first-branch-setup-title" className="rounded-2xl border border-ui-border bg-ui-surface p-4">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id="first-branch-setup-title" className="font-semibold text-ui-text">{ar ? 'تجهيز أول فرع' : 'Set up your first branch'}</h2>
          <button type="button" onClick={() => setHideFirstBranchSetup(true)}
            className="min-h-10 rounded-lg px-2 text-sm font-medium text-ui-muted hover:bg-ui-page-alt">
            {ar ? 'إخفاء خطوات التجهيز' : 'Hide setup steps'}
          </button>
        </div>
        <ol className="flex list-decimal flex-wrap gap-x-8 gap-y-2 ps-5 text-sm">
          {setupLinks.map(link => <li key={link.route}><Link className="inline-flex min-h-10 items-center font-semibold text-ui-primary underline-offset-4 hover:underline"
            to={link.route}>{ar ? link.ar : link.en}</Link></li>)}
        </ol>
      </section>
    )}
    <PageHeader
      title={organizationName || (ar ? 'لوحة التحكم' : 'Dashboard')}
      subtitle={runtime.description[ar ? 'ar' : 'en'] || undefined}
      primaryAction={canCreateSale ? (
        <Link
          to={APP_ROUTES.pos}
          aria-label={ar ? 'نقطة البيع' : 'Open POS'}
          className="inline-flex h-11 min-w-11 items-center justify-center gap-1.5 rounded-full bg-ui-primary px-3 text-xs font-bold text-ui-primary-fg shadow-ui-sm hover:opacity-95 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary sm:px-4 sm:text-sm"
        >
          <ShoppingCart className="h-4 w-4" />
          <span className="hidden min-[440px]:inline">{ar ? 'نقطة البيع' : 'Open POS'}</span>
        </Link>
      ) : undefined}
      actions={(
        <div className="flex flex-wrap items-center gap-1 sm:gap-2" data-testid="dashboard-period-tools">
          <div role="group" aria-label={ar ? 'فترة لوحة التحكم' : 'Dashboard period'} className="inline-flex max-w-full flex-wrap items-center gap-1 rounded-xl border border-ui-border-strong bg-ui-page-alt p-0.5">
            {(Object.keys(rangeLabels) as Range[]).map((item) => (
              <button
                key={item}
                type="button"
                aria-pressed={range === item}
                onClick={() => updateView('range', item)}
                className={`min-h-11 min-w-11 rounded-lg px-2 text-xs font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ui-primary sm:px-3 sm:text-[13px] ${range === item ? 'bg-ui-primary-soft text-ui-primary ring-1 ring-inset ring-ui-primary/30' : 'text-ui-muted hover:text-ui-text'}`}
              >
                {rangeLabels[item][ar ? 0 : 1]}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => { void load(); setPriorityRefresh(value => value + 1); }}
              className="flex h-11 w-11 items-center justify-center rounded-full border border-ui-border-strong bg-ui-surface text-ui-muted shadow-ui-sm hover:text-ui-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ui-primary"
              aria-label={ar ? 'تحديث' : 'Refresh'}
            >
              <RefreshCw className={`h-4 w-4 ${refreshing ? 'motion-safe:animate-spin' : ''}`} />
            </button>
            {!canViewSales && can('sales.view') && canAccessPath(APP_ROUTES.sales) && (
              <Link to={APP_ROUTES.sales} className="text-xs font-semibold text-ui-primary underline-offset-4 hover:underline">
                {ar ? 'عرض الفواتير' : 'View invoices'}
              </Link>
            )}
          </div>
        </div>
      )}
    />

    <DashboardStandbyBar />

    {!priorityCurrency && !currencyPending && !loading && readBranchIds.length > 0 && (canViewSales || canViewPurchases || canViewExpenses) &&
      <p role="status" className="rounded-xl border border-ui-warning/30 bg-ui-warning-soft px-3 py-2 text-sm text-ui-warning">{currencyNotice}</p>}
    {error && <div role="alert"  className="rounded-[20px] border border-ui-danger/30 bg-ui-danger-soft p-4 text-sm font-bold text-ui-danger">{error}</div>}

    {loading ? <div role="status" className="flex items-center gap-2 rounded-xl border border-ui-border bg-ui-surface px-3 py-2 text-sm text-ui-muted"><RefreshCw aria-hidden="true" className="h-4 w-4 animate-spin text-ui-primary" />{ar ? 'جاري تحميل المؤشرات…' : 'Loading indicators…'}</div> : null}
    <>
      {(canViewSales || canViewPos) && (
        <WorkspaceKpiGrid as="section" key={`${branchScope.scopeKey}:${range}:${settings?.currency || 'EGP'}`} data-testid="dashboard-permission-kpis" aria-label={ar ? 'المؤشرات الرئيسية' : 'Key indicators'} className="grid gap-2.5 dashboard-fill-grid dashboard-key-grid">
          {canViewSales && <Metric testId="kpi-net-sales" pending={moneyPending(salesPending)} icon={BarChart3} title={ar ? 'صافي المبيعات' : 'Net sales'} value={metricValue('sales')} detail={subtotalNotice} format={money} previous={salesAvailable && canCompare ? previous.sales : 0} selected={metric === 'sales'} onSelect={() => updateView('metric', '')} sparkValues={salesAvailable && priorityCurrency ? chart.map((p) => p.sales) : undefined} ar={ar} />}
          {canViewSales && <Metric testId="kpi-orders" pending={salesPending} icon={ReceiptText} title={ar ? 'إجمالي الطلبات' : 'Total orders'} value={metricValue('orders', false)} detail={subtotalNotice} format={formatOrderCount} previous={salesAvailable && canCompare ? previous.orders : 0} selected={metric === 'orders'} onSelect={() => updateView('metric', 'orders')} ar={ar} />}
          {canViewSales && <Metric testId="kpi-net-payments" pending={moneyPending(salesPending)} icon={CreditCard} title={ar ? 'صافي المبلغ المحصّل' : 'Net collected'} value={metricValue('payments')} detail={subtotalNotice} format={money} previous={salesAvailable && canCompare ? previous.payments : 0} selected={metric === 'payments'} onSelect={() => updateView('metric', 'payments')} ar={ar} />}
          {canViewPos && <Metric testId="kpi-open-order-value" icon={Wallet} title={ar ? 'قيمة الطلبات المفتوحة' : 'Open order value'} value={priorityCurrency ? openOrderValue : null} format={money} pending={moneyPending(openOrderPending)}
             detail={<>{openOrderSummary?.count != null && <div>{ar ? 'عدد الطلبات المفتوحة' : 'Open orders'}: {formatOrderCount(openOrderSummary.count)}</div>}{openOrderDetail && <div role="status">{openOrderDetail}</div>}</>}
             href={canViewFloorPlan ? '/floor-plan' : undefined} ar={ar} />}
        </WorkspaceKpiGrid>
      )}

      {canViewSales && (
        <div data-testid="dashboard-operational-overview" className={`grid gap-3 ${showAnalysisBesideOrders ? 'lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] items-stretch' : 'grid-cols-1'}`}>
          <Card className="min-w-0">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 aria-live="polite" className="text-lg font-bold text-ui-text">{analysis.title}</h2>
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
                {metric === 'sales' && range === 'month' && (
                  <div role="group" aria-label={ar ? 'تجميع الرسم' : 'Chart grouping'} className="flex rounded-full border border-ui-border bg-ui-page-alt p-0.5">
                    <button type="button" aria-pressed={!groupByWeek} onClick={() => updateView('group', '')}
                      className="rounded-full px-3 py-1.5 aria-pressed:bg-ui-surface aria-pressed:text-ui-text aria-pressed:shadow-ui-sm">
                      {ar ? 'يومي' : 'Daily'}
                    </button>
                    <button type="button" aria-pressed={groupByWeek} onClick={() => updateView('group', 'week')}
                      className="rounded-full px-3 py-1.5 aria-pressed:bg-ui-surface aria-pressed:text-ui-text aria-pressed:shadow-ui-sm">
                      {ar ? 'أسبوعي' : 'Weekly'}
                    </button>
                  </div>
                )}
                {metric === 'sales' && canCompare && (
                  <button type="button" aria-pressed={compare} onClick={() => updateView('compare', compare ? '' : '1')}
                    className="rounded-full border border-ui-border px-3 py-1.5 aria-pressed:border-ui-primary aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary">
                    {ar ? 'مقارنة بالفترة السابقة' : 'Compare previous period'}
                  </button>
                )}
                <button type="button" onClick={() => setExpanded(true)} className="rounded-full border border-ui-border px-3 py-1.5 hover:bg-ui-page-alt">
                  {ar ? 'توسيع العرض' : 'Expand view'}
                </button>
                {analysis.href && <Link to={analysis.href} className="rounded-full bg-ui-primary-soft px-3 py-1.5 text-ui-primary hover:bg-ui-primary hover:text-ui-primary-fg">{ar ? 'فتح التقرير' : 'Open report'}</Link>}
              </div>
            </div>
            <div aria-hidden={expanded}>{renderAnalysis(false)}</div>
            <Modal manageFocus open={expanded} onClose={() => setExpanded(false)} title={analysis.title} size="xl">
              {expanded && renderAnalysis(true)}
            </Modal>
          </Card>

          <Card className="flex min-w-0 flex-col">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-bold text-ui-text">{ar ? 'أحدث الطلبات' : 'Recent orders'}</h2>
              {canAccessPath(APP_ROUTES.sales) && (
                <Link to={APP_ROUTES.sales} className="text-xs font-semibold text-ui-primary underline-offset-4 hover:underline">
                  {ar ? 'عرض الفواتير' : 'View invoices'}
                </Link>
              )}
            </div>
            {!salesAvailable && recent.length > 0 && <p className="mb-1 text-xs text-ui-muted">{ar ? 'الطلبات المتاحة من الفروع التي تم تحميلها' : 'Recorded orders from available branches'}</p>}
            {recent.length ? (
              <ul className="flex flex-1 flex-col justify-evenly divide-y divide-ui-border">
                {recent.map((sale) => (
                  <li key={sale.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-1.5 text-sm">
                    <span className="min-w-0 break-all font-semibold text-ui-text">{sale.invoice_number || '—'}</span>
                    <span className="text-ui-muted tabular-nums">{branchAmount(netSaleAmount(sale), sale.branch_id)}</span>
                  </li>
                ))}
              </ul>
            ) : salesAvailable ? <Empty ar={ar} /> : <DataPending ar={ar} loading={salesPending} />}
            <div className="mt-2 border-t border-ui-border pt-2" data-testid="dashboard-collection-meter">
              <div className="mb-1 flex items-center justify-between gap-2 text-xs">
                <span className="font-semibold text-ui-muted">{ar ? 'نسبة التحصيل من صافي المبيعات' : 'Collected of net sales'}</span>
                <span className="font-bold tabular-nums text-ui-text">{salesAvailable && priorityCurrency ? formatPercent(collectionRatio, 1) : (moneyPending(salesPending) ? (ar ? 'جاري التحميل…' : 'Loading…') : (ar ? 'غير متاح' : 'Unavailable'))}</span>
              </div>
              {salesAvailable && priorityCurrency && <WorkspaceMeter value={collectionRatio} height="xs" />}
            </div>
          </Card>
        </div>
      )}

      {canViewSales && (!salesAvailable || showBranchHighlights || productRows.length > 0 || byBranchProducts.some(group => group.products.length)) && (
        <section className="grid gap-3 dashboard-fill-grid" data-testid="dashboard-sales-highlights">
          {can('branches.manage') && (showBranchHighlights || !salesAvailable) && (
            <Card className="min-w-0">
              <h2 className="mb-2 font-bold text-ui-text">{ar ? 'الفروع حسب صافي المبيعات' : 'Branches by net sales'}</h2>
              {!salesAvailable && <DataPending ar={ar} loading={salesPending} />}
              {branchRows.map(([id, row]) => (
                <div key={id} className="mb-2 last:mb-0">
                  <div className="mb-1 flex flex-wrap justify-between gap-x-3 gap-y-1 text-sm">
                    <span className="font-semibold text-ui-text">{branchName(id)}</span>
                    <span className="text-ui-muted tabular-nums">{formatNumber(row.orders, 0)} · {branchAmount(row.sales, id)}</span>
                  </div>
                  {priorityCurrency && <WorkspaceMeter value={row.sales} max={maxBranchSales} tone="primary" height="xs" />}
                </div>
              ))}
            </Card>
          )}
          {(!salesAvailable || productRows.length > 0 || byBranchProducts.some(group => group.products.length)) && (
            <Card className="min-w-0">
              <h2 className="mb-2 font-bold text-ui-text">{ar ? 'أكثر الأصناف مبيعًا' : 'Top selling items'}</h2>
              {!salesAvailable && <DataPending ar={ar} loading={salesPending} />}
              {byBranchProducts.filter(group => group.products.length > 0).map(({ branchId, products }) => (
                <details key={branchId} className="py-1.5">
                  <summary className="cursor-pointer text-sm font-semibold">{branchName(branchId)}</summary>
                  <ul className="divide-y divide-ui-border">{products.map(row => (
                    <li key={row.name} className="flex justify-between gap-2 py-1 text-sm">
                      <span>{row.name}</span><span>{formatNumber(row.quantity, 2)}</span>
                    </li>
                  ))}</ul>
                </details>
              ))}
              <ul className="divide-y divide-ui-border">
                {productRows.map(([name, qty]) => (
                  <li key={name} className="flex justify-between gap-2 py-1.5 text-sm">
                    <span className="break-words font-semibold text-ui-text">{name}</span>
                    <span className="shrink-0 text-ui-muted">{formatNumber(qty, 2)}</span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </section>
      )}

      {(supportsConsumption || supportsStock || supportsCredit || supportsPayables) && (
        <section aria-labelledby="dashboard-priority-title" data-testid="dashboard-priority-indicators">
          <h2 id="dashboard-priority-title" className="mb-2 text-base font-bold text-ui-text">{ar ? 'المخزون والآجل' : 'Stock and outstanding balances'}</h2>
          <div className="dashboard-balanced-metrics">
            {supportsConsumption && <Metric testId="kpi-consumption-value" pending={moneyPending(consumption.pending || waitingForBranch)} icon={Layers3}
              title={ar ? 'صافي قيمة الاستهلاك' : 'Net consumption value'} value={consumption.value} format={priorityMoney}
              detail={priorityDetail(consumption, ar ? 'استهلاك الخامات المسجّل خلال الفترة' : 'Recorded raw consumption in the period')}
              href={readBranchIds.length === 1 ? consumptionDetail : undefined} ar={ar} />}
            {supportsStock && <Metric testId="kpi-current-stock-value" pending={moneyPending(stockValue.pending || waitingForBranch)} icon={Package}
              title={ar ? 'قيمة المخزون الحالية' : 'Current stock value'} value={stockValue.value} format={priorityMoney}
              detail={priorityDetail(stockValue, ar ? 'بالأسعار المعتمدة حاليًا' : 'At current authoritative cost')} href={`${APP_ROUTES.stockBalances}?scope=selected`} ar={ar} />}
            {supportsCredit && <Metric testId="kpi-customer-credit" pending={moneyPending(balancePending)} icon={CreditCard}
              title={ar ? 'الآجل المستحق لنا' : 'Outstanding receivables'} value={credit.value} format={priorityMoney}
              detail={priorityDetail(credit, ar ? 'رصيد الذمم المدينة حتى اليوم' : 'Receivable balance as of today')}
              href={creditReport} ar={ar} />}
            {supportsPayables && <Metric testId="kpi-supplier-outstanding" pending={moneyPending(balancePending)} icon={ReceiptText}
              title={ar ? 'المستحق للموردين' : 'Due to suppliers'} value={payables.value} format={priorityMoney}
              detail={priorityDetail(payables, ar ? 'رصيد غير مسدّد حتى اليوم' : 'Unpaid balance as of today')} href={payablesDetail} ar={ar} />}
          </div>
        </section>
      )}

      {(canViewSales || canViewPurchases || canViewExpenses || canViewBusinessRecords || canViewFinancial || canViewInventory) && (
        <section aria-labelledby="dashboard-detail-metrics-heading" data-testid="dashboard-detail-metrics">
          <h2 id="dashboard-detail-metrics-heading" className="mb-2 text-base font-bold text-ui-text">{ar ? 'مؤشرات إضافية' : 'More indicators'}</h2>
          <div className="dashboard-balanced-metrics" data-testid="dashboard-balanced-metrics">
            {canViewSales && <Metric testId="kpi-average-order" pending={moneyPending(salesPending)} icon={Calculator} title={ar ? 'متوسط قيمة الطلب' : 'Average order'} value={salesAvailable && priorityCurrency ? (current.orders ? current.sales / current.orders : 0) : null} format={money} previous={canCompare && previous.orders ? previous.sales / previous.orders : 0} href={reportLink('sales')} ar={ar} />}
            {canViewSales && <Metric testId="kpi-discounts" pending={moneyPending(salesPending)} icon={Calculator} title={ar ? 'الخصومات' : 'Discounts'} value={metricValue('discounts')} detail={subtotalNotice} format={money} previous={salesAvailable && canCompare ? previous.discounts : 0} href={reportLink('sales')} ar={ar} />}
            {canViewSales && <Metric testId="kpi-returns" pending={moneyPending(salesPending)} icon={ReceiptText} title={ar ? 'المرتجعات' : 'Returns'} value={metricValue('returns')} detail={subtotalNotice} format={money} previous={salesAvailable && canCompare ? previous.returns : 0} href={reportLink('returns')} ar={ar} />}
            {canViewPurchases && <Metric testId="kpi-purchases" pending={moneyPending(opsPending('purchases'))} icon={ShoppingCart} title={ar ? 'المشتريات' : 'Purchases'} value={priorityCurrency ? ops.purchases : null} format={money} previous={0} href="/purchases" ar={ar} />}
            {canViewExpenses && <Metric testId="kpi-expenses" pending={moneyPending(opsPending('expenses'))} icon={Wallet} title={ar ? 'المصروفات' : 'Expenses'} value={priorityCurrency ? ops.expenses : null} format={money} previous={0} href="/expenses" ar={ar} />}
            {canViewBusinessRecords && <Metric testId="kpi-business-records" pending={!!organizationId && opsPending('businessRecords')} icon={ReceiptText} title={runtime.navigation.menuLabels['business-records']?.[ar ? 'ar' : 'en'] || (ar ? 'سجلات النشاط' : 'Business records')} value={ops.businessRecords} format={formatOrderCount} previous={0} href={APP_ROUTES.businessRecords} ar={ar} />}
            {canViewFinancial && <Metric testId="kpi-accounting-expenses" pending={moneyPending(financePending)} icon={Wallet}
              title={ar ? 'المصروفات المحاسبية' : 'Accounting expenses'} value={finance.expenses} format={money}
              detail={ar ? 'من قائمة الدخل' : 'From the income statement'} href={incomeDetail} ar={ar} />}
            {canViewFinancial && <Metric testId="kpi-accounting-net-profit" pending={moneyPending(financePending)} icon={TrendingUp}
              title={ar ? 'صافي الربح المحاسبي' : 'Accounting net profit'} value={finance.profit} format={money}
              detail={ar ? 'من قائمة الدخل' : 'From the income statement'} href={incomeDetail} ar={ar} />}
            {canViewInventory && <Metric testId="kpi-low-stock-count" pending={inventoryPending} icon={AlertTriangle}
              title={ar ? 'أصناف بمخزون منخفض' : 'Low-stock items'} value={scopedStockAlerts?.count ?? null} format={formatOrderCount}
              detail={ar ? 'حسب الرصيد الحالي' : 'Based on current stock'} href={stockDetail} ar={ar} />}
          </div>
        </section>
      )}

      {canViewInventory && lowStock.length > 0 && <Card className="ui-accent-alert border-ui-warning/30"><div className="mb-3 flex items-center gap-2 font-black text-ui-warning"><AlertTriangle className="h-5 w-5" />{ar ? 'تنبيه المخزون المنخفض' : 'Low stock alert'}</div><div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-5">{lowStock.map((row) => <Link key={row.key} to={canAccessPath(APP_ROUTES.stockBalances) ? `${APP_ROUTES.stockBalances}?record=${row.itemId}` : APP_ROUTES.inventory} className="rounded-xl bg-ui-page-alt p-3"><p className="truncate text-sm font-bold text-ui-text">{row.name || '—'}</p><p className="mt-1 text-xs text-ui-warning">{formatNumber(row.quantity, 3)} / {formatNumber(row.threshold, 3)}</p></Link>)}</div></Card>}
    </>
    {visibleQuickActions.length > 0 && (
      <section data-testid="business-runtime-quick-actions" className="grid gap-2.5 dashboard-fill-grid">
        {visibleQuickActions.map((action) => (
          <Link
            key={action.id}
            to={action.route}
            className="flex items-center justify-between gap-2 rounded-[18px] border border-ui-border bg-ui-surface px-3 py-2.5 text-sm font-semibold text-ui-text shadow-ui-sm transition hover:-translate-y-0.5 hover:border-ui-primary/40 hover:shadow-ui"
          >
            <span>{ar ? action.ar : action.en}</span>
            <span className="grid h-7 w-7 place-items-center rounded-full bg-ui-primary-soft text-xs font-bold text-ui-primary">→</span>
          </Link>
        ))}
      </section>
    )}

  </div></div>;
}