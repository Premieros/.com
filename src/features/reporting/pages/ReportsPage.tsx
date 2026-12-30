import { additiveReportCountKeys, sameUnitQuantityTotals } from '../reportColumnTotals';
import { loadCurrentRawStockRows } from '../services/currentRawStockRows';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { loadRecordedModifierSales, summarizeRecordedModifierSales } from '../services/recordedModifierSales';
import { readBranchBatches } from '../readBranchBatches';
import { retryTransientRead } from '../services/retryTransientRead';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { DeferredDesktopTable, OptionalDesktopTableBoundary } from '@/components/design/OptionalDesktopTable';
import { useDesktopPresentation } from '@/components/design/useDesktopPresentation';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Download, TrendingUp, ShoppingCart, Receipt, Package, BarChart3, CreditCard, Users, List, Layers, AlertTriangle, FileDown, Printer, UserCheck, RotateCcw, SlidersHorizontal, Trash2, Table2, Columns3, Plus, Filter, ChevronDown } from 'lucide-react';
import { costing, reporting, supabase } from '@/api';
import { useAuth } from '@/context/AuthContext';
import { stashReportReturnView, takeReportReturnView } from '../reportReturnView';
import { useLanguage } from '@/context/LanguageContext';
import { useTableViewport } from '@/components/useTableViewport';
import { PageHeader, Card } from '@/components/PageHeader';
import { Button } from '@/components/Button';
import { Modal } from '@/components/Modal';
import { formatFinancialCurrency, formatDate, formatPercent, todayISO } from '@/lib/format';
import { reportDateRangeUtc } from '@/lib/businessTime';
import { reportDatePreset, type ReportDatePreset } from '../reportDatePresets';
import { ReportDateRangeControl } from '../components/ReportDateRangeControl';
import { ReportAnchoredPopover } from '../components/ReportAnchoredPopover';
import { reportPivotDimensions, REPORT_ROW_COUNT } from '../reportPivot';
import { prepareReportPivotOutput } from '../reportPivotOutput';
import { loadCurrentInventoryLevels } from '../services/currentInventoryLevels';
import { exportReportInBackground } from '../services/exportReportInBackground';
import { useToast } from '@/components/Toast';
import { downloadCSV, openPrintWindow } from '@/lib/reportExport';
import { useBranchFilter } from '@/lib/useBranchFilter';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useColumnPreferences } from '../useColumnPreferences';
import { orderReportColumns, projectReportColumns } from '../reportColumnLayout';
import { reportSummaryPresentation } from '../reportSummaryPresentation';
import { filterAndSortReportRows, paginateReportRows, type ReportSortDirection } from '../reportTablePresentation';
import { linkSourceSale, sourceSaleId, linkSourceClosedDay, sourceClosedDay, type ClosedDaySource } from '../reportSourceLinks';
import { SavedBusinessDayEvidence } from '../components/SavedBusinessDayEvidence';
import { APP_ROUTES } from '@/core/navigation/routes';
import { ColumnPicker } from '../ColumnPicker';
import { useCustomReports } from '../useCustomReports';
import { getReportExcelProfile } from '../reportExcelProfiles';
import { requireFinancialReport } from '../services/requireFinancialReport';
import {
  incompleteReportPayload, isRecordedNumber, requireCompleteReportRow, requireCompleteReportRows,
  readDailyClosingCoverage, requireIncomeStatementAmounts,
} from '../services/requireCompleteReportPayload';
import type { SavedReportConfig } from '../useCustomReports';
import { CustomReportBar } from '../CustomReportBar';
import { ReportFilterBar } from '../ReportFilterBar';
import { ReportAnalysisPanel, type ReportAnalysisView } from '../components/ReportAnalysisPanel';
import { loadExpenseCategoryOptions, loadReportFilterOptions } from '../services/reportFilterOptions';
import { classifyReportFailure, describeReportFailure, type ReportFailure } from '../reportFailure';
import { loadExpenseReportRows, loadPurchaseReportRows, loadSalesReportRows } from '../services/reportCoreLoaders';
import { loadCashierPerformanceRows, loadDetailedInvoiceRows, loadReturnRows, loadEmployeeSalesSummary } from '../services/reportSalesLoaders';
import { loadComponentConsumptionRows, loadInventoryBatchRows, loadLowStockSources, loadSalesByProductItems, loadSalesByProductSummary, loadTopConsumedComponentRows, loadTopConsumedProductItems, loadWasteRows } from '../services/reportInventoryLoaders';
import { useBranches } from '@/hooks/useBranches';
import { useSettings } from '@/context/SettingsContext';
import {
  REPORT_FILTER_DIMS,
  DATE_DRIVEN_REPORTS,
  ORDER_TYPE_OPTIONS,
  PAYMENT_METHOD_OPTIONS,
  SALE_STATUS_OPTIONS,
  type ReportFilters,
  type ReportFilterKey,
  type ReportType,
} from '../reportFilters';
import {
  allocateSaleNetRevenue,
  netPurchaseAmount,
  netSaleAmount,
  netSaleItemQuantity,
  netSaleItemRevenue,
  netSalePayment,
} from '../numericIntegrity';

const PremierReportAntTable = lazy(() => import('@/components/design/PremierReportAntTable').then(({ PremierReportAntTable }) => ({ default: PremierReportAntTable })));

type FinancialReportType = 'trial_balance' | 'ledger' | 'treasury_statement' | 'inventory_movement' | 'income' | 'balance_sheet' | 'ar_aging' | 'ap_aging' | 'aging_summary' | 'cash_flow' | 'party_statement';
type PeriodKey = 'custom' | ReportDatePreset;

export interface ReportsPageActions {
  canExport: boolean;
  canPrint: boolean;
  canSave: boolean;
  exportExcel: () => void;
  print: () => void;
  save: () => void;
}
interface ReportsPageProps {
  controlledReportType?: ReportType;
  onReportTypeChange?: (type: ReportType) => void;
  controlledFrom?: string;
  controlledTo?: string;
  lockDateRange?: boolean;
  onActionsReady?: (actions: ReportsPageActions | null) => void;
  onAppliedPeriodChange?: (range: { from: string; to: string }) => void;
  standalone?: boolean;
}

export function ReportsPage({ controlledReportType, onReportTypeChange, controlledFrom, controlledTo, onActionsReady, onAppliedPeriodChange, standalone = false, lockDateRange = false }: ReportsPageProps = {}) {
  /* REPORT-BRANCH-AUDIT-2026 */
  const { t, lang } = useLanguage();
  const can = useCan();
  const history = useHistoryAccess();
  const navigate = useNavigate();
  const branchFilter = useBranchFilter();
  const branchScope = useBranchScope();
  const reportBranchIds = branchScope.selectedBranchIds;
  const { user } = useAuth();
  const location = useLocation();
  const [params] = useSearchParams();
  const { show } = useToast();
  const exportJob = useRef<AbortController | null>(null);
  const exportAllowed = can('reports.export');
  useEffect(() => () => { exportJob.current?.abort(); }, [user?.id, branchScope.scopeKey, exportAllowed]);
  const returnKey = `${user?.id ?? ''}:${branchScope.scopeKey}:${location.key}:${controlledReportType ?? ''}`;
  const [restored] = useState(() => !lockDateRange && standalone && user?.id ? takeReportReturnView(returnKey) : undefined);
  const [reportType, setReportType] = useState<ReportType>(controlledReportType || 'sales');
  const [closedDaySource,setClosedDaySource] = useState<ClosedDaySource | null>(null);
  const canInspectSavedClose = can('reports.view') && can('reports.financial') && can('history.unlimited');
  useEffect(()=>{setClosedDaySource(null);},[user?.id,branchScope.scopeKey,reportType,canInspectSavedClose]);
  const [from, setFrom] = useState(() => (lockDateRange ? controlledFrom : restored?.from || controlledFrom) || history.minDate || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => (lockDateRange ? controlledTo : restored?.to || controlledTo) || todayISO());
  const [period, setPeriod] = useState<PeriodKey>('custom');
  const inventoryViewAllowed = can('inventory.view');
  const inventoryCostAllowed = inventoryViewAllowed && can('reports.costing');
  const inventoryScope = JSON.stringify([user?.id, branchScope.scopeKey, inventoryViewAllowed, inventoryCostAllowed]);
  const inventoryResultScope = useRef<string | null>(null);
  useEffect(() => () => { exportJob.current?.abort(); }, [inventoryScope]);
  const [inventoryAsOf, setInventoryAsOf] = useState('');
  const [loadedData, setData] = useState<Record<string, unknown>[]>([]);
  const data = reportType === 'inventory' && inventoryResultScope.current !== inventoryScope ? [] : loadedData;
  const [tableSearch, setTableSearch] = useState(restored?.search ?? '');
  const [analysisView, setAnalysisView] = useState<ReportAnalysisView>('list');
  const [groupBy, setGroupBy] = useState('');
  const [productPivotColumn, setProductPivotColumn] = useState('');
  const [productPivotMeasure, setProductPivotMeasure] = useState(REPORT_ROW_COUNT);
  const [tableSort, setTableSort] = useState<string | null>(restored?.sort ?? null);
  const [tableSortDirection, setTableSortDirection] = useState<ReportSortDirection>(restored?.sortDirection ?? 'asc');
  const [tablePage, setTablePage] = useState(restored?.page ?? 1);
  const [tablePageSize, setTablePageSize] = useState(restored?.pageSize ?? 25);
  const presentedRows = useMemo(
    () => filterAndSortReportRows(data, tableSearch, tableSort, tableSortDirection),
    [data, tableSearch, tableSort, tableSortDirection],
  );
  const pagedRows = useMemo(
    () => paginateReportRows(presentedRows, tablePage, tablePageSize),
    [presentedRows, tablePage, tablePageSize],
  );
  const [summary, setSummary] = useState({ total: 0, count: 0 });
  const [loading, setLoading] = useState(false);
  const [reportError, setReportError] = useState(false);
  const [reportFailure, setReportFailure] = useState<ReportFailure | null>(null);
  const [filters, setFilters] = useState<ReportFilters>(() => {
    if (restored) return restored.filters;
    const orderType = params.get('order_type');
    return standalone && orderType && [...ORDER_TYPE_OPTIONS, 'car', 'quick', 'other'].includes(orderType)
      && REPORT_FILTER_DIMS[reportType].includes('order_type') ? { order_type: orderType } : {};
  });
  const appliedReport = useRef({ from, to, filters });
  const generation = useRef(0);
  const activeReportScope = useRef('');
  const productResultScope = useRef<string | null>(null);
  activeReportScope.current = JSON.stringify([user?.id, branchScope.scopeKey, reportType, reportType === 'inventory' ? inventoryScope : '']);
  const modifierSourceNote = lang === 'ar'
    ? 'القيم من بنود الفواتير المحفوظة بعد المرتجعات، بدون توزيع ضريبة الفاتورة أو خصمها أو رسومها.'
    : 'Values come from saved invoice lines after returns, without allocating invoice-level tax, discount, or fees.';

  const initialScroll = useRef(restored?.scrollY);
  const [filtersDirty, setFiltersDirty] = useState(false);
  const [reportToolsOpen, setReportToolsOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const exportAnchor=useRef<HTMLButtonElement>(null);
  const columnAnchor=useRef<HTMLButtonElement>(null);
  const [detailFiltersOpen, setDetailFiltersOpen] = useState(false);
  const [filterOptionsStatus, setFilterOptionsStatus] = useState<'loading' | 'error' | 'ready'>('ready');
  const filtersBeforeEditing = useRef<{ from: string; to: string; period: PeriodKey; filters: ReportFilters; dirty: boolean } | null>(null);
  const [queryVersion, setQueryVersion] = useState(0);
  const [options, setOptions] = useState<{
    warehouses: { id: string; name: string }[];
    cashiers: { id: string; full_name: string | null; email: string | null }[];
    customers: { id: string; name: string; name_en: string | null }[];
    suppliers: { id: string; name: string; name_en: string | null }[];
    products: { id: string; name: string; name_en: string | null }[];
    categories: { id: string; name: string; name_en: string | null }[];
    tables: { id: string; name: string }[];
    expenseCategories: string[];
  }>({ warehouses: [], cashiers: [], customers: [], suppliers: [], products: [], categories: [], tables: [], expenseCategories: [] });

  useEffect(() => {
    if (controlledReportType) {
      setReportType((prev) => {
        if (prev !== controlledReportType) {
          setFilters({});
          setFiltersDirty(false);
          onReportTypeChange?.(controlledReportType);
          return controlledReportType;
        }
        return prev;
      });
    }
  }, [controlledReportType, onReportTypeChange]);

  const latestReportActions = useRef<Pick<ReportsPageActions, 'exportExcel' | 'print' | 'save'>>({
    exportExcel: () => undefined, print: () => undefined, save: () => undefined,
  });
  const lastControlledRange = useRef({ from: controlledFrom, to: controlledTo });
  useEffect(() => {
    if (!controlledFrom || !controlledTo) return;
    if (lastControlledRange.current.from === controlledFrom && lastControlledRange.current.to === controlledTo) return;
    lastControlledRange.current = { from: controlledFrom, to: controlledTo };
    setFrom(controlledFrom);
    setTo(controlledTo);
    setQueryVersion((version) => version + 1);
  }, [controlledFrom, controlledTo]);

  const effectiveBranchFilter = reportBranchIds.length === 1 ? reportBranchIds[0] : null;
  const { branches } = useBranches();
  const reportBranchSet = new Set(reportBranchIds);
  const reportBranches = branches.filter((branch) => reportBranchSet.has(branch.id));
  const branchColumn = lang === 'ar' ? 'الفرع' : 'Branch';
  const branchNameById = (branchId: unknown): string => {
    const id = typeof branchId === 'string' ? branchId : '';
    const branch = branches.find((item) => item.id === id);
    return (lang === 'ar' ? branch?.name : (branch?.name_en || branch?.name)) || (lang === 'ar' ? 'فرع غير معروف' : 'Unknown branch');
  };
  const withBranch = (branchId: unknown, row: Record<string, unknown>): Record<string, unknown> => ({
    ...row,
    [branchColumn]: branchNameById(branchId),
  });
  const { effectiveSettings } = useSettings();
  const currency = effectiveSettings(effectiveBranchFilter || branchFilter)?.currency || 'EGP';
  const { visibleColumns, toggleColumn, showAllColumns, restoreVisibleColumns, columnOrder, moveColumn, resetColumnOrder } = useColumnPreferences(reportType);
  const { savedReports, saveReport, deleteReport } = useCustomReports();
  const reportBranchLabel = reportBranchIds.length === 1
    ? branchNameById(reportBranchIds[0])
    : branchScope.allBranchesSelected
      ? (lang === 'ar' ? `إجمالي الفروع (${reportBranchIds.length})` : `All branches (${reportBranchIds.length})`)
      : (lang === 'ar' ? `${reportBranchIds.length} فروع محددة` : `${reportBranchIds.length} selected branches`);

  const financialTypes: { key: FinancialReportType; label: string }[] = [
    { key: 'trial_balance', label: t('trialBalance') },
    { key: 'ledger', label: t('generalLedger') },
    { key: 'treasury_statement', label: lang === 'ar' ? 'كشف حساب بنك / خزنة' : 'Bank / Treasury Statement' },
    { key: 'inventory_movement', label: lang === 'ar' ? 'حركة صنف' : 'Item Movement' },
    { key: 'income', label: t('incomeStatement') },
    { key: 'balance_sheet', label: t('balanceSheet') },
    { key: 'ar_aging', label: t('arAging') },
    { key: 'ap_aging', label: t('apAging') },
    { key: 'aging_summary', label: t('agingSummary') },
    { key: 'cash_flow', label: t('cashFlow') },
    { key: 'party_statement', label: t('partyStatement') },
  ];
  const canFinancial = can('reports.financial');

  function handleReportTypeSelect(value: string) {
    if (financialTypes.some((f) => f.key === value)) {
      const allowed = history.clampRange(from, to);
      navigate(`/reports?section=financial&view=${value}&from=${allowed.from}&to=${allowed.to}`);
      return;
    }
    setFilters({});
    setFiltersDirty(false);
    setReportType(value as ReportType);
    onReportTypeChange?.(value as ReportType);
  }

  const handleSaveCustomReport = () => {
    const name = prompt(lang === 'ar' ? 'اسم التقرير:' : 'Report name:');
    if (!name?.trim()) return;
    saveReport(name.trim(), reportType, visibleColumns, filters);
  };

  const handleRestoreCustomReport = (config: SavedReportConfig) => {
    handleReportTypeSelect(config.reportType);
    restoreVisibleColumns(config.reportType, config.visibleColumns);
    setFilters(config.filters || {});
    filtersBeforeEditing.current = null;
    setDetailFiltersOpen(false);
    setFiltersDirty(false);
    setQueryVersion((version) => version + 1);
  };

  const closeDetailFilters = () => {
    const saved = filtersBeforeEditing.current;
    if (saved) {
      setFrom(saved.from);
      setTo(saved.to);
      setPeriod(saved.period);
      setFilters(saved.filters);
      setFiltersDirty(saved.dirty);
    }
    filtersBeforeEditing.current = null;
    setDetailFiltersOpen(false);
  };

  const openDetailFilters = () => {
    filtersBeforeEditing.current = { from, to, period, filters, dirty: filtersDirty };
    setDetailFiltersOpen(true);
  };

  const runReport = () => {
    filtersBeforeEditing.current = null;
    setDetailFiltersOpen(false);
    setFiltersDirty(false);
    setQueryVersion((version) => version + 1);
  };

  function applyPeriod(key: PeriodKey) {
    if (key === 'custom') { setPeriod(key); return; }
    const range = reportDatePreset(key);
    const allowed = history.clampRange(range.from, range.to);
    setPeriod(key);
    setFrom(allowed.from);
    setTo(allowed.to);
    setFiltersDirty(true);
  }

  useEffect(() => {
    if (!detailFiltersOpen || reportBranchIds.length === 0) return;

    let cancelled = false;
    setFilterOptionsStatus('loading');
    setOptions({ warehouses: [], cashiers: [], customers: [], suppliers: [], products: [], categories: [], tables: [], expenseCategories: [] });
    (async () => {
      const dims = new Set(REPORT_FILTER_DIMS[reportType]);
      const [choices, expenseCategories] = await Promise.all([
        loadReportFilterOptions(reportBranchIds, {
          warehouse: dims.has('warehouse'),
          cashier: dims.has('cashier') || dims.has('buyer'),
          customer: dims.has('customer'),
          supplier: dims.has('supplier'),
          product: dims.has('product'),
          category: dims.has('category') && reportType !== 'expenses',
          table: dims.has('table'),
        }),
        reportType === 'expenses' ? loadExpenseCategoryOptions(reportBranchIds) : Promise.resolve([]),
      ]);

      if (cancelled) return;
      setOptions({ ...choices, expenseCategories });
      setFilterOptionsStatus('ready');
    })().catch(() => { if (!cancelled) setFilterOptionsStatus('error'); });

    return () => { cancelled = true; };
  }, [detailFiltersOpen, reportType, branchScope.scopeKey, reportBranchIds, user?.id]);

  useEffect(() => {
    void loadReport();
    // Date/filter edits are intentionally applied only when the user presses
    // "Run report". This avoids repeated report queries while configuring filters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reportType, branchScope.scopeKey, branches, history.unlimited, queryVersion, reportBranchIds, inventoryScope]);

  async function loadReport() {
    const request = ++generation.current;
    const scope = activeReportScope.current;
    const current = () => request === generation.current && scope === activeReportScope.current;
    if (reportType === 'sales_by_product') { productResultScope.current = null; setData([]); setSummary({total:0,count:0}); }
    if (reportType === 'inventory') { inventoryResultScope.current = null; setInventoryAsOf(''); setData([]); setSummary({total:0,count:0}); }
    appliedReport.current = { from, to, filters };
    setLoading(true);
    setReportError(false);
    setReportFailure(null);
    const markIncomplete = (cause: unknown) => {
      if (!current()) return;
      setReportFailure(previous => previous ?? classifyReportFailure(cause, reportBranchIds));
      setReportError(true);
    };
    const recordedBranchResults = async <T, R>(targets: readonly T[], read: (branch: T) => Promise<R>) => {
      const outcomes = await readBranchBatches(targets, async branch => {
        try { return { ok: true as const, value: await retryTransientRead(() => read(branch)) }; }
        catch (cause) { return { ok: false as const, cause }; }
      });
      if (current()) outcomes.forEach(outcome => { if (!outcome.ok) markIncomplete(outcome.cause); });
      return outcomes.flatMap(outcome => outcome.ok ? [outcome.value] : []);
    };
    try {
      const allowed = history.clampRange(from, to);
      appliedReport.current = { ...allowed, filters };
      onAppliedPeriodChange?.(allowed);
      if (allowed.from !== from) setFrom(allowed.from);
      if (allowed.to !== to) setTo(allowed.to);
      const { startIso: fromTs, endExclusiveIso: toExclusiveTs } = reportDateRangeUtc(allowed.from, allowed.to);

      if (reportType === 'sales') {
        const sales = await loadSalesReportRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
          filters,
        });
        const rows = sales.map((sale: Record<string, unknown>) => {
          const net = netSaleAmount(sale);
          const cashier = sale.cashier as { full_name?: string; email?: string } | null;
          const warehouse = sale.warehouse as { name?: string } | null;
          return linkSourceSale(withBranch(sale.branch_id, {
            [lang === 'ar' ? 'الفاتورة' : 'Invoice']: sale.invoice_number,
            [lang === 'ar' ? 'التاريخ' : 'Date']: formatDate(sale.created_at as string, lang),
            [lang === 'ar' ? 'العميل' : 'Customer']: (sale.customer as { name?: string })?.name || '',
            [lang === 'ar' ? 'المستخدم' : 'User']: cashier?.full_name || cashier?.email || '',
            [lang === 'ar' ? 'المخزن' : 'Warehouse']: warehouse?.name || '',
            [lang === 'ar' ? 'نوع الطلب' : 'Order Type']: sale.order_type || '',
            [lang === 'ar' ? 'طريقة الدفع' : 'Payment Method']: sale.payment_method || '',
            [lang === 'ar' ? 'الحالة' : 'Status']: sale.status || '',
            [lang === 'ar' ? 'قبل الخصم والضريبة' : 'Subtotal']: Number(sale.subtotal || 0),
            [lang === 'ar' ? 'الخصم' : 'Discount']: Number(sale.discount_amount || 0),
            [lang === 'ar' ? 'الضريبة' : 'Tax']: Number(sale.tax_amount || 0),
            [lang === 'ar' ? 'إجمالي الفاتورة' : 'Invoice Total']: Number(sale.total || 0),
            [lang === 'ar' ? 'المدفوع' : 'Paid']: Number(sale.paid_amount || 0),
            [lang === 'ar' ? 'المرتجع' : 'Refunded']: Number(sale.refunded_amount || 0),
            [lang === 'ar' ? 'صافي التحصيل' : 'Net Collection']: net,
          }), sale.id);
        });
        setData(rows);
        setSummary({ total: sales.reduce((sum: number, sale: Record<string, unknown>) => sum + netSaleAmount(sale), 0), count: sales.length });
      } else if (reportType === 'purchases') {
        const purchases = await loadPurchaseReportRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
          filters,
        });
        const rows = purchases.map((purchase: Record<string, unknown>) => withBranch(purchase.branch_id, {
          [lang === 'ar' ? 'الفاتورة' : 'Invoice']: purchase.invoice_number,
          [lang === 'ar' ? 'التاريخ' : 'Date']: formatDate(purchase.created_at as string, lang),
          [lang === 'ar' ? 'المورد' : 'Supplier']: (purchase.supplier as { name?: string })?.name || '',
          [lang === 'ar' ? 'الإجمالي الأصلي' : 'Original Total']: Number(purchase.total || 0),
          [lang === 'ar' ? 'مرتجع المشتريات' : 'Returned']: Number(purchase.returned_amount || 0),
          [lang === 'ar' ? 'صافي المشتريات' : 'Net Purchases']: netPurchaseAmount(purchase),
        }));
        setData(rows);
        setSummary({ total: purchases.reduce((sum: number, purchase: Record<string, unknown>) => sum + netPurchaseAmount(purchase), 0), count: purchases.length });
      } else if (reportType === 'expenses') {
        const expenses = await loadExpenseReportRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          from,
          to,
          filters,
        });
        const rows = expenses.map((expense: Record<string, unknown>) => withBranch(expense.branch_id, {
          [lang === 'ar' ? 'التاريخ' : 'Date']: formatDate(expense.expense_date as string, lang),
          [lang === 'ar' ? 'الفئة' : 'Category']: expense.category || '',
          [lang === 'ar' ? 'الوصف' : 'Description']: expense.description || '',
          [lang === 'ar' ? 'المبلغ' : 'Amount']: Number(expense.amount || 0),
        }));
        setData(rows);
        setSummary({ total: expenses.reduce((sum: number, expense: Record<string, unknown>) => sum + Number(expense.amount || 0), 0), count: expenses.length });
      } else if (reportType === 'profit') {
        const targetBranches = reportBranches;
        const results = await recordedBranchResults(targetBranches, async (branch) => {
          const result = await reporting.getIncomeStatement({ p_branch_id: branch.id, p_from_date: from, p_to_date: to });
          const statement = requireIncomeStatementAmounts(requireFinancialReport(result, 'income', branch.id), branch.id);
          return { branch, statement };
        });
        if (!current()) return;
        const rows = results.map(({ branch, statement }) => withBranch(branch.id, {
          [lang === 'ar' ? 'الفترة' : 'Period']: `${from} - ${to}`,
          [lang === 'ar' ? 'صافي الإيراد' : 'Net Revenue']: Number(statement?.net_revenue || 0),
          [lang === 'ar' ? 'تكلفة البضاعة المباعة' : 'COGS']: Number(statement?.cogs || 0),
          [lang === 'ar' ? 'مجمل الربح' : 'Gross Profit']: Number(statement?.gross_profit || 0),
          [lang === 'ar' ? 'المصروفات' : 'Expenses']: Number(statement?.expenses || 0),
          [lang === 'ar' ? 'صافي الربح' : 'Net Profit']: Number(statement?.net_income || 0),
        }));
        const netProfit = results.reduce((sum, row) => sum + Number(row.statement?.net_income || 0), 0);
        setData(rows);
        setSummary({ total: netProfit, count: rows.length });
      } else if (reportType === 'inventory' && inventoryViewAllowed) {
        const levels = await loadCurrentInventoryLevels({branchIds: reportBranchIds, warehouseId: filters.warehouse, includeCost: inventoryCostAllowed});
        if (!current()) return;
        const unknown = lang === 'ar' ? 'غير مسجل' : 'Not recorded';
        const unavailable = lang === 'ar' ? 'غير متاح' : 'Unavailable';
        const costSources: Record<string,string> = {
          published_raw_price: lang === 'ar' ? 'سعر خامة منشور' : 'Published raw price',
          product_catalog_cost: lang === 'ar' ? 'تكلفة المنتج الحالية' : 'Current product catalog cost',
          inventory_unit_catalog_cost: lang === 'ar' ? 'تكلفة وحدة المخزون الحالية' : 'Current inventory-unit catalog cost',
          no_published_price_zero: lang === 'ar' ? 'لا يوجد سعر منشور' : 'No published price',
        };
        const rows=levels.map(level=>withBranch(level.branchId,{
          [lang === 'ar' ? 'الصنف' : 'Item']:level.name,
          [lang === 'ar' ? 'النوع' : 'Type']:level.itemType==='product'?(lang==='ar'?'منتج':'Product'):level.itemType==='raw'?(lang==='ar'?'خامة':'Raw material'):(lang==='ar'?'وحدة مخزون':'Inventory unit'),
          [lang === 'ar' ? 'الكود' : 'Code']:level.code??unknown,
          [lang === 'ar' ? 'المستودع' : 'Warehouse']:level.warehouse??unknown,
          [lang === 'ar' ? 'وحدة القياس' : 'Measurement unit']:level.unit??unknown,
          [lang === 'ar' ? 'الكمية' : 'Quantity']:level.quantity,
          ...(inventoryCostAllowed?{
            [lang === 'ar' ? 'العملة الحالية' : 'Current currency']:level.currency??unavailable,
            [lang === 'ar' ? 'تكلفة الوحدة الحالية' : 'Current unit cost']:level.unitCost??unavailable,
            [lang === 'ar' ? 'قيمة الرصيد الحالية' : 'Current stock value']:level.stockValue??unavailable,
            [lang === 'ar' ? 'مصدر التكلفة' : 'Cost source']:level.costSource?costSources[level.costSource]??unavailable:unavailable,
          }:{}),
        }));
        inventoryResultScope.current=inventoryScope;
        setInventoryAsOf(new Date().toISOString());
        setData(rows);
        setSummary({total:rows.length,count:rows.length});
      } else if (reportType === 'inventory') {
        const { rawRows, unitRows } = await loadInventoryBatchRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          warehouseId: filters.warehouse,
        });
        if (!current()) return;
        if ([...rawRows,...unitRows].some(row=>!reportBranchSet.has(String(row.branch_id||'')) || filters.warehouse && row.warehouse_id !== filters.warehouse || !isRecordedNumber(row.quantity))) {
          throw new Error(`FINANCIAL_REPORT_INCOMPLETE:inventory:${reportBranchIds[0]||''}:INVALID_PAYLOAD`);
        }
        const stockMap = new Map<string, { branchId: string; warehouse: string; item: string; code: string; type: string; quantity: number }>();
        rawRows.forEach((row: Record<string, unknown>) => {
          const material = row.raw_material as { id?: string; name?: string; code?: string } | null;
          const warehouse = row.warehouse as { name?: string } | null;
          const branchId = String(row.branch_id || '');
          const warehouseId = String(row.warehouse_id || '');
          const itemId = String(material?.id || '');
          const key = `raw:${branchId}:${warehouseId}:${itemId}`;
          const current = stockMap.get(key) || {
            branchId,
            warehouse: warehouse?.name || '-',
            item: material?.name || '-',
            code: material?.code || '',
            type: lang === 'ar' ? 'خامة' : 'Raw material',
            quantity: 0,
          };
          current.quantity += Number(row.quantity || 0);
          stockMap.set(key, current);
        });
        unitRows.forEach((row: Record<string, unknown>) => {
          const unit = row.unit as { id?: string; name?: string; barcode?: string } | null;
          const warehouse = row.warehouse as { name?: string } | null;
          const branchId = String(row.branch_id || '');
          const warehouseId = String(row.warehouse_id || '');
          const itemId = String(unit?.id || '');
          const key = `unit:${branchId}:${warehouseId}:${itemId}`;
          const current = stockMap.get(key) || {
            branchId,
            warehouse: warehouse?.name || '-',
            item: unit?.name || '-',
            code: unit?.barcode || '',
            type: lang === 'ar' ? 'وحدة مخزون' : 'Inventory unit',
            quantity: 0,
          };
          current.quantity += Number(row.quantity || 0);
          stockMap.set(key, current);
        });
        const rows = Array.from(stockMap.values())
          .sort((a, b) => a.item.localeCompare(b.item))
          .map((row) => withBranch(row.branchId, {
            [lang === 'ar' ? 'الصنف' : 'Item']: row.item,
            [lang === 'ar' ? 'النوع' : 'Type']: row.type,
            [lang === 'ar' ? 'الكود' : 'Code']: row.code,
            [lang === 'ar' ? 'المستودع' : 'Warehouse']: row.warehouse,
            [lang === 'ar' ? 'الكمية' : 'Quantity']: row.quantity,
          }));
        if (!current()) return;
        inventoryResultScope.current=inventoryScope;
        setInventoryAsOf(new Date().toISOString());
        setData(rows);
        setSummary({ total: rows.length, count: rows.length });
      } else if (reportType === 'sales_by_payment') {
        const targetBranchIds = reportBranchIds;
        const results = await readBranchBatches(targetBranchIds, (branchId) => reporting.getSalesByPaymentReport({
          p_branch_id: branchId,
          p_from: fromTs,
          p_to: toExclusiveTs,
          p_payment_method: filters.payment_method || null,
          p_order_type: filters.order_type || null,
          p_warehouse_id: filters.warehouse || null,
          p_cashier_id: filters.cashier || null,
          p_status: filters.status || null,
        }));
        const methodLabels: Record<string, string> = {
          cash: t('cash'),
          card: t('card'),
          transfer: t('transfer'),
          credit: lang === 'ar' ? 'آجل — مستحق من العميل' : 'Credit — Customer outstanding',
          employee_credit: lang === 'ar' ? 'آجل موظفين' : 'Employee Credit',
          bank_legacy: lang === 'ar' ? 'بنك تاريخي غير مصنف' : 'Legacy Bank (Unclassified)',
          other: lang === 'ar' ? 'أخرى' : 'Other',
        };
        let paymentSummaryTotal = 0;
        let paymentInvoiceCount = 0;
        const methodRows = results.flatMap((result, index) => {
          const raw = requireFinancialReport(result, 'sales_by_payment', targetBranchIds[index]);
          if (!Array.isArray(raw.rows) || !raw.summary || typeof raw.summary !== 'object') {
            throw new Error('FINANCIAL_REPORT_INCOMPLETE:sales_by_payment:' + targetBranchIds[index] + ':INVALID_PAYLOAD');
          }
          const summaryRow = (raw.summary as Record<string, unknown> | null) || {};
          paymentSummaryTotal += Number(summaryRow.sales_total || 0);
          paymentInvoiceCount += Number(summaryRow.invoice_count || 0);
          const branchId = targetBranchIds[index];
          return raw.rows.map((item) => {
            const row = item as Record<string, unknown>;
            return {
              branchId,
              method: String(row.method || 'other'),
              total: Number(row.sales_total || 0),
              count: Number(row.invoice_count || 0),
              sourceQuality: String(row.source_quality || 'canonical'),
            };
          });
        });
        const rows = methodRows.map((row) => withBranch(row.branchId, {
          [lang === 'ar' ? 'طريقة الدفع' : 'Payment Method']: methodLabels[row.method] || row.method,
          [lang === 'ar' ? 'صافي المبيعات' : 'Net Sales']: row.total,
          [lang === 'ar' ? 'عدد الفواتير' : 'Invoices']: row.count,
          [lang === 'ar' ? 'مصدر البيانات' : 'Data Source']:
            row.sourceQuality === 'legacy_journal_fallback'
              ? (lang === 'ar' ? 'قيد تاريخي موثق' : 'Verified legacy journal')
              : row.sourceQuality === 'receivable'
                ? (lang === 'ar' ? 'ذمم مدينة' : 'Receivable')
                : (lang === 'ar' ? 'تفاصيل الدفع' : 'Payment details'),
        }));
        setData(rows);
        setSummary({
          total: paymentSummaryTotal,
          count: paymentInvoiceCount,
        });
      } else if (reportType === 'sales_by_employee') {
        const sales = await loadEmployeeSalesSummary({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
          filters,
        });
        if (!current()) return;
        const sorted = [...sales].sort((a, b) => b.net_sales - a.net_sales);
        const label = (employee: typeof sorted[number]) => employee.cashier_name || (lang === 'ar' ? 'غير معروف' : 'Unknown');
        const rows = sorted.map((employee) => withBranch(employee.branch_id, {
          [lang === 'ar' ? 'الموظف' : 'Employee']: label(employee),
          [lang === 'ar' ? 'صافي المبيعات' : 'Net Sales']: employee.net_sales,
          [lang === 'ar' ? 'الفواتير' : 'Invoices']: employee.invoice_count,
          [lang === 'ar' ? 'متوسط الفاتورة' : 'Avg Invoice']: employee.invoice_count > 0 ? employee.net_sales / employee.invoice_count : 0,
        }));
        setData(rows);
        setSummary({
          total: sales.reduce((sum, employee) => sum + employee.net_sales, 0),
          count: sales.reduce((sum, employee) => sum + employee.invoice_count, 0),
        });
      } else if (reportType === 'sales_by_product' && filters.recorded_modifier_combinations) {
        const products = summarizeRecordedModifierSales(await loadRecordedModifierSales({ branchIds: reportBranchIds, fromTs, toExclusiveTs, filters }),lang);
        if (!current()) return;
        productResultScope.current = scope;
        const rows = products.map(product => withBranch(product.branchId, {
          [lang === 'ar' ? 'المنتج' : 'Product']: product.name,
          [lang === 'ar' ? 'الوحدة' : 'Unit']: product.unit,
          [lang === 'ar' ? 'الإضافات المسجلة' : 'Recorded Modifiers']: product.options,
          [lang === 'ar' ? 'صافي الكمية' : 'Net Quantity']: product.quantity,
          [lang === 'ar' ? 'صافي البنود المسجل' : 'Recorded Line Net']: product.total,
        }));
        setData(rows);
        setSummary({ total: products.reduce((sum, product) => sum + product.total, 0), count: rows.length });
      } else if (reportType === 'sales_by_product') {
        const productScope = { branchId: effectiveBranchFilter || null, branchIds: reportBranchIds, fromTs, toExclusiveTs, filters };
        const summary = await loadSalesByProductSummary(productScope);
        if (!current()) return;
        if (summary !== null) {
          productResultScope.current = scope;
          const productName = (p: typeof summary[number]) => p.product_name || (lang === 'ar' ? 'اسم الصنف غير مسجل تاريخيًا' : 'Historical item name not recorded');
          setData(summary.map(product => withBranch(product.branch_id, {
            [lang === 'ar' ? 'المنتج' : 'Product']: productName(product),
            [lang === 'ar' ? 'صافي الكمية' : 'Net Quantity']: product.quantity,
            [lang === 'ar' ? 'صافي الإيراد' : 'Net Revenue']: product.net_cents / 100,
          })));
          setSummary({ total: summary.reduce((sum, product) => sum + product.net_cents, 0) / 100, count: summary.length });
        } else {
          // Compatibility only for databases awaiting the additive migration.
          const items = await loadSalesByProductItems(productScope);
          if (!current()) return;
          const saleBaseTotals = new Map<string, number>();
          items.forEach((item: Record<string, unknown>) => {
            const saleId = String(item.sale_id || '');
            saleBaseTotals.set(saleId, (saleBaseTotals.get(saleId) || 0) + netSaleItemRevenue(item));
          });
          const prodMap = new Map<string, { branchId: string; name: string; quantity: number; total: number }>();
          items.forEach((item: Record<string, unknown>) => {
            if ((filters.product && item.product_id !== filters.product)
              || (filters.category && item.product_category_id_snapshot !== filters.category)) return;
            const sale = item.sale as { branch_id?: string; total?: number | string | null; refunded_amount?: number | string | null } | null;
            const name = String(item.product_name_snapshot || (lang === 'ar' ? 'اسم الصنف غير مسجل تاريخيًا' : 'Historical item name not recorded'));
            const branchId = String(sale?.branch_id || '');
            const key = `${branchId}\u0000${name}`;
            const existing = prodMap.get(key) || { branchId, name, quantity: 0, total: 0 };
            const baseRevenue = netSaleItemRevenue(item);
            const saleBase = saleBaseTotals.get(String(item.sale_id || '')) || 0;
            const authoritativeSaleNet = netSaleAmount(sale || {});
            const allocatedRevenue = allocateSaleNetRevenue(baseRevenue, authoritativeSaleNet, saleBase);
            existing.quantity += netSaleItemQuantity(item);
            existing.total += allocatedRevenue;
            prodMap.set(key, existing);
          });
          const rows = Array.from(prodMap.values()).sort((a, b) => b.total - a.total).map((product) => withBranch(product.branchId, {
            [lang === 'ar' ? 'المنتج' : 'Product']: product.name,
            [lang === 'ar' ? 'صافي الكمية' : 'Net Quantity']: product.quantity,
            [lang === 'ar' ? 'صافي الإيراد' : 'Net Revenue']: product.total,
          }));
          productResultScope.current = scope;
          setData(rows);
          setSummary({ total: Array.from(prodMap.values()).reduce((sum, product) => sum + product.total, 0), count: rows.length });
        }
      } else if (reportType === 'detailed_invoices') {
        const sales = await loadDetailedInvoiceRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
          filters,
        });
        const rows = sales.map((sale: Record<string, unknown>) => {
          const customer = sale.customer as { name?: string } | null;
          const cashier = sale.cashier as { full_name?: string } | null;
          return linkSourceSale(withBranch(sale.branch_id, {
            [lang === 'ar' ? 'رقم الفاتورة' : 'Invoice']: sale.invoice_number,
            [lang === 'ar' ? 'التاريخ' : 'Date']: formatDate(sale.created_at as string, lang),
            [lang === 'ar' ? 'العميل' : 'Customer']: customer?.name || '-',
            [lang === 'ar' ? 'أمين الصندوق' : 'Cashier']: cashier?.full_name || '-',
            [lang === 'ar' ? 'طريقة الدفع' : 'Payment']: sale.payment_method,
            [lang === 'ar' ? 'الإجمالي الأصلي' : 'Original Total']: Number(sale.total || 0),
            [lang === 'ar' ? 'المرتجع' : 'Refunded']: Number(sale.refunded_amount || 0),
            [lang === 'ar' ? 'صافي الفاتورة' : 'Net Total']: netSaleAmount(sale),
            [lang === 'ar' ? 'صافي المدفوع' : 'Net Paid']: netSalePayment(sale),
            [lang === 'ar' ? 'الحالة' : 'Status']: sale.status,
          }), sale.id);
        });
        setData(rows);
        setSummary({ total: sales.reduce((sum: number, sale: Record<string, unknown>) => sum + netSaleAmount(sale), 0), count: rows.length });
      } else if (reportType === 'component_consumption') {
        const tx = await loadComponentConsumptionRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
          filters,
        });
        const map = new Map<string, { branchId: string; name: string; qty: number; cost: number; count: number }>();
        tx.forEach((row: Record<string, unknown>) => {
          const name = String(row.product_name_snapshot || (lang === 'ar' ? 'اسم الصنف غير مسجل تاريخيًا' : 'Historical item name not recorded'));
          const branchId = String(row.branch_id || '');
          const key = `${branchId}\u0000${name}`;
          const current = map.get(key) || { branchId, name, qty: 0, cost: 0, count: 0 };
          const qty = -Number(row.quantity || 0);
          current.qty += qty;
          current.cost += qty * Number(row.unit_cost || 0);
          current.count += 1;
          map.set(key, current);
        });
        const rows = Array.from(map.values()).sort((a, b) => b.qty - a.qty).map((row) => withBranch(row.branchId, {
          [lang === 'ar' ? 'المكوّن' : 'Component']: row.name,
          [lang === 'ar' ? 'الكمية المستهلكة' : 'Consumed Qty']: row.qty,
          [lang === 'ar' ? 'تكلفة الاستهلاك' : 'Consumption Cost']: row.cost,
          [lang === 'ar' ? 'عدد الحركات' : 'Movements']: row.count,
        }));
        setData(rows);
        setSummary({ total: Array.from(map.values()).reduce((sum, row) => sum + row.cost, 0), count: rows.length });
      } else if (reportType === 'top_consumed_components') {
        const tx = await loadTopConsumedComponentRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
          filters,
        });
        const map = new Map<string, { branchId: string; name: string; qty: number }>();
        tx.forEach((row: Record<string, unknown>) => {
          const name = String(row.product_name_snapshot || (lang === 'ar' ? 'اسم الصنف غير مسجل تاريخيًا' : 'Historical item name not recorded'));
          const branchId = String(row.branch_id || '');
          const key = `${branchId}\u0000${name}`;
          const current = map.get(key) || { branchId, name, qty: 0 };
          current.qty += -Number(row.quantity || 0);
          map.set(key, current);
        });
        const rows = Array.from(map.values()).sort((a, b) => b.qty - a.qty).map((row) => withBranch(row.branchId, {
          [lang === 'ar' ? 'المكوّن' : 'Component']: row.name,
          [lang === 'ar' ? 'الكمية المستهلكة' : 'Consumed Qty']: row.qty,
        }));
        setData(rows);
        setSummary({ total: rows.length, count: rows.length });
      } else if (reportType === 'top_consumed_products') {
        const items = await loadTopConsumedProductItems({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
          filters,
        });
        const prodMap = new Map<string, { branchId: string; name: string; quantity: number }>();
        items.forEach((item: Record<string, unknown>) => {
          const sale = item.sale as { branch_id?: string } | null;
          const name = String(item.product_name_snapshot || (lang === 'ar' ? 'اسم الصنف غير مسجل تاريخيًا' : 'Historical item name not recorded'));
          const branchId = String(sale?.branch_id || '');
          const key = `${branchId}\u0000${name}`;
          const existing = prodMap.get(key) || { branchId, name, quantity: 0 };
          existing.quantity += netSaleItemQuantity(item);
          prodMap.set(key, existing);
        });
        const rows = Array.from(prodMap.values()).sort((a, b) => b.quantity - a.quantity).map((product) => withBranch(product.branchId, {
          [lang === 'ar' ? 'المنتج' : 'Product']: product.name,
          [lang === 'ar' ? 'صافي الكمية' : 'Net Quantity']: product.quantity,
        }));
        setData(rows);
        setSummary({ total: rows.length, count: rows.length });
      } else if (reportType === 'recipe_costs') {
        const overviewResults = await Promise.all(
          reportBranchIds.map(async (branchId) => ({
            branchId,
            result: await costing.getOverview({ p_branch_id: branchId }),
          })),
        );
        const overviewRows = overviewResults.flatMap(({ branchId, result }) => {
          const overview = requireFinancialReport(result, 'recipe_costs', branchId);
          if (!Array.isArray(overview)) incompleteReportPayload('recipe_costs', branchId);
          return overview.map((row) => ({
            ...requireCompleteReportRow(row, 'recipe_costs', branchId, {
              text: ['product_id', 'product_name'], numbers: ['recipe_item_count', 'actual_cost'],
            }),
            __branch_id: branchId,
          }));
        });
        const category = filters.category
          ? await supabase.from('categories').select('name').in('branch_id', reportBranchIds)
            .eq('id', filters.category).maybeSingle()
          : null;
        if (category?.error) throw category.error;
        const categoryName = category?.data?.name ?? filters.category ?? '';
        const matchingRows = overviewRows
          .filter((row) => row.recipe_item_count > 0)
          .filter((row) => !filters.product || row.product_id === filters.product)
          .filter((row) => !categoryName || row.category_name === categoryName);

        // Read published prices only for the products in the scoped report.
        const currentPrices = new Map<string, number>();
        for (const branchId of reportBranchIds) {
          const productIds = [...new Set(matchingRows.filter(row => row.__branch_id === branchId).map(row => row.product_id))];
          for (let offset = 0; offset < productIds.length; offset += 100) {
            const { data, error } = await supabase.from('v_current_sale_prices')
              .select('item_id,sale_price').eq('item_type', 'product')
              .eq('branch_id', branchId).in('item_id', productIds.slice(offset, offset + 100));
            if (error) throw error;
            if (!Array.isArray(data)) incompleteReportPayload('recipe_costs', branchId);
            for (const price of data) {
              if (!isRecordedNumber(price.sale_price) || !price.item_id) incompleteReportPayload('recipe_costs', branchId);
              currentPrices.set(branchId + ':' + price.item_id, Number(price.sale_price));
            }
          }
        }
        const rows = matchingRows
          .map((row) => {
            const salePrice = currentPrices.get(row.__branch_id + ':' + row.product_id);
            if (salePrice === undefined) incompleteReportPayload('recipe_costs', row.__branch_id);
            return withBranch(row.__branch_id, {
              [lang === 'ar' ? 'المنتج' : 'Product']: row.product_name,
              [lang === 'ar' ? 'تكلفة المكونات' : 'Component Cost']: Number(row.actual_cost),
              [lang === 'ar' ? 'سعر البيع' : 'Sale Price']: salePrice,
              [lang === 'ar' ? 'الهامش' : 'Margin']: salePrice - Number(row.actual_cost),
            });
          });
        setData(rows);
        setSummary({ total: rows.reduce((sum, row) => sum + Number(row[lang === 'ar' ? 'تكلفة المكونات' : 'Component Cost'] || 0), 0), count: rows.length });
      } else if (reportType === 'low_stock') {
        const { rawMasters, rawBalances, unitMasters, unitBatches } = await loadLowStockSources(
          effectiveBranchFilter || null,
          reportBranchIds,
        );
        const rawQty = new Map<string, number>();
        rawBalances.forEach((row: Record<string, unknown>) => {
          const key = `${String(row.branch_id || '')}:${String(row.raw_material_id || '')}`;
          rawQty.set(key, (rawQty.get(key) || 0) + Number(row.quantity || 0));
        });
        const unitQty = new Map<string, number>();
        unitBatches.forEach((row: Record<string, unknown>) => {
          const key = `${String(row.branch_id || '')}:${String(row.unit_id || '')}`;
          unitQty.set(key, (unitQty.get(key) || 0) + Number(row.quantity || 0));
        });
        const stockRows: Array<{ branchId: string; item: string; code: string; type: string; qty: number; threshold: number }> = [];
        rawMasters.forEach((row: Record<string, unknown>) => {
          const branchId = String(row.branch_id || '');
          const key = `${branchId}:${String(row.id || '')}`;
          stockRows.push({
            branchId,
            item: String(row.name || '-'),
            code: String(row.code || ''),
            type: lang === 'ar' ? 'خامة' : 'Raw material',
            qty: rawQty.get(key) || 0,
            threshold: Number(row.min_stock ?? 0),
          });
        });
        unitMasters.forEach((row: Record<string, unknown>) => {
          const branchId = String(row.branch_id || '');
          const key = `${branchId}:${String(row.id || '')}`;
          stockRows.push({
            branchId,
            item: String(row.name || '-'),
            code: String(row.barcode || ''),
            type: lang === 'ar' ? 'وحدة مخزون' : 'Inventory unit',
            qty: unitQty.get(key) || 0,
            threshold: Number(row.low_stock_threshold ?? row.min_stock ?? 0),
          });
        });
        const rows = stockRows
          .filter((row) => row.qty <= row.threshold)
          .sort((a, b) => a.qty - b.qty || a.item.localeCompare(b.item))
          .map((row) => withBranch(row.branchId, {
            [lang === 'ar' ? 'الصنف' : 'Item']: row.item,
            [lang === 'ar' ? 'النوع' : 'Type']: row.type,
            [lang === 'ar' ? 'الكود' : 'Code']: row.code,
            [lang === 'ar' ? 'الكمية' : 'Quantity']: row.qty,
            [lang === 'ar' ? 'الحد الأدنى' : 'Low Stock Threshold']: row.threshold,
          }));
        setData(rows);
        setSummary({ total: 0, count: rows.length });
      } else if (reportType === 'cashier_performance') {
        const sales = await loadCashierPerformanceRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
        });
        const empMap = new Map<string, { branchId: string; name: string; total: number; count: number; refundCount: number }>();
        sales.forEach((sale: Record<string, unknown>) => {
          if (filters.cashier && sale.cashier_id !== filters.cashier) return;
          if (filters.warehouse && sale.warehouse_id !== filters.warehouse) return;
          const cashier = sale.users as { full_name?: string; email?: string } | null;
          const name = cashier?.full_name || cashier?.email || (lang === 'ar' ? 'غير معروف' : 'Unknown');
          const branchId = String(sale.branch_id || '');
          const key = `${branchId}\u0000${String(sale.cashier_id || name)}`;
          const existing = empMap.get(key) || { branchId, name, total: 0, count: 0, refundCount: 0 };
          existing.total += netSaleAmount(sale);
          existing.count += 1;
          if (Number(sale.refunded_amount || 0) > 0 || ['returned', 'refunded', 'cancelled'].includes(String(sale.status || ''))) existing.refundCount += 1;
          empMap.set(key, existing);
        });
        const rows = Array.from(empMap.values()).sort((a, b) => b.total - a.total).map((employee) => withBranch(employee.branchId, {
          [lang === 'ar' ? 'الموظف' : 'Employee']: employee.name,
          [lang === 'ar' ? 'الفواتير' : 'Invoices']: employee.count,
          [lang === 'ar' ? 'صافي المبيعات' : 'Net Sales']: employee.total,
          [lang === 'ar' ? 'متوسط الفاتورة' : 'Avg Order']: employee.count > 0 ? employee.total / employee.count : 0,
          [lang === 'ar' ? 'المرتجعات' : 'Refunds']: employee.refundCount,
          [lang === 'ar' ? 'نسبة المرتجعات' : 'Refund Rate']: employee.count > 0 ? `${Math.round((employee.refundCount / employee.count) * 100)}%` : '0%',
        }));
        setData(rows);
        setSummary({ total: Array.from(empMap.values()).reduce((sum, employee) => sum + employee.total, 0), count: Array.from(empMap.values()).reduce((sum, employee) => sum + employee.count, 0) });
      } else if (reportType === 'returns') {
        const returns = await loadReturnRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
        });
        const statusLabels: Record<string, string> = {
          returned: lang === 'ar' ? 'مرتجع' : 'Returned', refunded: t('refunded'), cancelled: t('statusCancelled'),
        };
        const rows = returns.map((sale: Record<string, unknown>) => {
          const customer = sale.customer as { name?: string } | null;
          const cashier = sale.cashier as { full_name?: string } | null;
          const refunded = Number(sale.refunded_amount || 0) || Number(sale.total || 0);
          return linkSourceSale(withBranch(sale.branch_id, {
            [lang === 'ar' ? 'رقم الفاتورة' : 'Invoice']: sale.invoice_number,
            [lang === 'ar' ? 'التاريخ' : 'Date']: formatDate(sale.created_at as string, lang),
            [lang === 'ar' ? 'العميل' : 'Customer']: customer?.name || '-',
            [lang === 'ar' ? 'أمين الصندوق' : 'Cashier']: cashier?.full_name || '-',
            [lang === 'ar' ? 'المبلغ المرتجع' : 'Refunded Amount']: refunded,
            [lang === 'ar' ? 'الحالة' : 'Status']: statusLabels[String(sale.status)] || sale.status,
          }), sale.id);
        });
        setData(rows);
        setSummary({ total: rows.reduce((sum, row) => sum + Number(row[lang === 'ar' ? 'المبلغ المرتجع' : 'Refunded Amount'] || 0), 0), count: rows.length });
      } else if (reportType === 'financial_reconciliation') {
        const targetBranchIds = reportBranchIds;
        const results = await readBranchBatches(targetBranchIds, (branchId) => reporting.getFinancialReconciliationReport({
          p_branch_id: branchId,
          p_from: fromTs,
          p_to: toExclusiveTs,
        }));
        const reconciliationRows: Record<string, unknown>[] = [];
        let totalNetSales = 0;
        let mismatchCount = 0;
        results.forEach((result, index) => {
          const branchId = targetBranchIds[index];
          const raw = requireFinancialReport(result, 'financial_reconciliation', branchId);
          if (!Array.isArray(raw.rows) || !raw.summary || typeof raw.summary !== 'object') {
            throw new Error('FINANCIAL_REPORT_INCOMPLETE:financial_reconciliation:' + branchId + ':INVALID_PAYLOAD');
          }
          const summaryRow = raw.summary as Record<string, unknown>;
          totalNetSales += Number(summaryRow.net_sales || 0);
          mismatchCount += Number(summaryRow.mismatch_count || 0);
          (raw.rows as unknown[]).forEach((item) => {
            const row = item as Record<string, unknown>;
            const status = String(row.reconciliation_status || 'matched');
            reconciliationRows.push(withBranch(branchId, {
              [lang === 'ar' ? 'التاريخ' : 'Date']: formatDate(String(row.created_at || ''), lang),
              [lang === 'ar' ? 'رقم الفاتورة' : 'Invoice']: String(row.invoice_number || ''),
              [lang === 'ar' ? 'صافي الفاتورة' : 'Net Sale']: Number(row.net_sale || 0),
              [lang === 'ar' ? 'كاش' : 'Cash']: Number(row.cash || 0),
              [lang === 'ar' ? 'كارت' : 'Card']: Number(row.card || 0),
              [lang === 'ar' ? 'تحويل' : 'Transfer']: Number(row.transfer || 0),
              [lang === 'ar' ? 'بنك تاريخي غير مصنف' : 'Legacy Bank']: Number(row.legacy_bank || 0),
              [lang === 'ar' ? 'آجل — مستحق من العميل' : 'Credit — Customer outstanding']: Number(row.credit || 0),
              [lang === 'ar' ? 'حركة الخزنة' : 'Cash GL']: Number(row.cash_gl || 0),
              [lang === 'ar' ? 'حركة البنك' : 'Bank GL']: Number(row.bank_gl || 0),
              [lang === 'ar' ? 'فرق الخزنة' : 'Cash Difference']: Number(row.cash_diff || 0),
              [lang === 'ar' ? 'فرق البنك' : 'Bank Difference']: Number(row.bank_diff || 0),
              [lang === 'ar' ? 'المطابقة' : 'Reconciliation']:
                status === 'mismatch'
                  ? (lang === 'ar' ? 'يوجد فرق' : 'Mismatch')
                  : status === 'matched_legacy'
                    ? (lang === 'ar' ? 'مطابق — مصدر تاريخي' : 'Matched — legacy source')
                    : (lang === 'ar' ? 'مطابق' : 'Matched'),
            }));
          });
        });
        setData(reconciliationRows);
        setSummary({ total: totalNetSales, count: mismatchCount });
      } else if (reportType === 'daily_closing_range') {
        const targetBranches = reportBranches;
        const results = await recordedBranchResults(targetBranches, async (branch) => {
          const result = await reporting.getDayClosingRangeReport({
            p_branch_id: branch.id,
            p_from_date: allowed.from,
            p_to_date: allowed.to,
          });
          const payload = requireFinancialReport(result, 'daily_closing_range', branch.id);
          return { branchId: branch.id, ...readDailyClosingCoverage(payload, branch.id, allowed.from, allowed.to) };
        });
        if (results.some(result => !result.complete)) {
          const branchId = results.find(result => !result.complete)?.branchId;
          markIncomplete(new Error(`FINANCIAL_REPORT_INCOMPLETE:daily_closing_range:${branchId}:RECORDED_COVERAGE`));
        }
        if (!current()) return;
        const recordedAmount = (value: unknown) => isRecordedNumber(value) ? Number(value) : '—';
        const rows = results.flatMap(({ branchId, rows: dayRows }) => dayRows.map((row) => linkSourceClosedDay(withBranch(branchId, {
          [lang === 'ar' ? 'اليوم' : 'Business Date']: String(row.business_date || ''),
          [lang === 'ar' ? 'إجمالي المبيعات' : 'Gross Sales']: recordedAmount(row.gross_sales),
          [lang === 'ar' ? 'الخصومات' : 'Discounts']: recordedAmount(row.discounts),
          [lang === 'ar' ? 'الضرائب' : 'Taxes']: recordedAmount(row.taxes),
          [lang === 'ar' ? 'المرتجعات' : 'Returns']: recordedAmount(row.returns),
          [lang === 'ar' ? 'صافي المبيعات' : 'Net Sales']: recordedAmount(row.net_sales),
          [lang === 'ar' ? 'كاش' : 'Cash']: recordedAmount(row.cash),
          [lang === 'ar' ? 'كارت' : 'Card']: recordedAmount(row.card),
          [lang === 'ar' ? 'تحويل' : 'Transfer']: recordedAmount(row.transfer),
          [lang === 'ar' ? 'آجل' : 'Credit']: recordedAmount(row.credit),
          [lang === 'ar' ? 'بنك تاريخي غير مصنف' : 'Legacy Bank']: recordedAmount(row.legacy_bank),
          [lang === 'ar' ? 'طرق دفع أخرى' : 'Other Payment']: recordedAmount(row.other_payment),
          [lang === 'ar' ? 'المصروفات' : 'Expenses']: recordedAmount(row.expenses),
          [lang === 'ar' ? 'مشتريات كاش' : 'Cash Purchases']: recordedAmount(row.cash_purchases),
          [lang === 'ar' ? 'صافي كاش بعد المنصرف' : 'Cash After Outflows']: recordedAmount(row.cash_after_outflows),
          [lang === 'ar' ? 'عدد الفواتير' : 'Invoices']: recordedAmount(row.invoice_count),
          [lang === 'ar' ? 'عدد الشفتات' : 'Shifts']: recordedAmount(row.shift_count),
          [lang === 'ar' ? 'حالة اليوم' : 'Day Status']:
            row.daily_close_status === 'closed'
              ? (lang === 'ar' ? 'مغلق' : 'Closed')
              : row.daily_close_status === 'open' ? (lang === 'ar' ? 'مفتوح' : 'Open') : '—',
        }),branchId,row.business_date,row.daily_close_status,scope,request)));
        setData(rows);
        setSummary({
          total: results.flatMap(result => result.rows).reduce((sum, row) => sum + (isRecordedNumber(row.net_sales) ? Number(row.net_sales) : 0), 0),
          count: rows.length,
        });
      } else if (reportType === 'raw_material_consumption') {
        const targetBranches = reportBranches;
        const results = await recordedBranchResults(targetBranches, async (branch) => {
          const result = await reporting.getRawMaterialConsumptionReport({
            p_branch_id: branch.id,
            p_from_date: allowed.from,
            p_to_date: allowed.to,
          });
          const payload = requireFinancialReport(result, 'raw_material_consumption', branch.id);
          return {
            branchId: branch.id,
            rows: requireCompleteReportRows(payload, 'raw_material_consumption', branch.id, {
              text: ['raw_material_id', 'raw_material_name'],
              numbers: ['opening_quantity', 'purchase_quantity', 'transfer_in_quantity', 'transfer_out_quantity',
                'sales_consumption_quantity', 'sales_consumption_value', 'waste_quantity', 'other_net_quantity',
                'closing_quantity', 'closing_value'],
            }),
          };
        });
        if (!current()) return;
        const rows = results.flatMap(({ branchId, rows: rawRows }) => rawRows.map((row) => withBranch(branchId, {
          [lang === 'ar' ? 'الخامة' : 'Raw Material']: row.raw_material_name || '-',
          [lang === 'ar' ? 'الكود' : 'Code']: row.raw_material_code || '',
          [lang === 'ar' ? 'الوحدة' : 'Unit']: row.unit_name || '',
          [lang === 'ar' ? 'رصيد أول المدة' : 'Opening Qty']: Number(row.opening_quantity || 0),
          [lang === 'ar' ? 'المشتريات كمية' : 'Purchase Qty']: Number(row.purchase_quantity || 0),
          [lang === 'ar' ? 'تحويلات داخلة' : 'Transfer In']: Number(row.transfer_in_quantity || 0),
          [lang === 'ar' ? 'تحويلات خارجة' : 'Transfer Out']: Number(row.transfer_out_quantity || 0),
          [lang === 'ar' ? 'استهلاك المبيعات' : 'Sales Consumption Qty']: Number(row.sales_consumption_quantity || 0),
          [lang === 'ar' ? 'قيمة الاستهلاك' : 'Consumption Value']: Number(row.sales_consumption_value || 0),
          [lang === 'ar' ? 'الهالك' : 'Waste Qty']: Number(row.waste_quantity || 0),
          [lang === 'ar' ? 'تسويات وحركات أخرى' : 'Other Net Qty']: Number(row.other_net_quantity || 0),
          [lang === 'ar' ? 'رصيد آخر المدة' : 'Closing Qty']: Number(row.closing_quantity || 0),
          [lang === 'ar' ? 'قيمة آخر المدة' : 'Closing Value']: Number(row.closing_value || 0),
        })));
        setData(rows);
        setSummary({
          total: rows.reduce((sum, row) => sum + Number(row[lang === 'ar' ? 'قيمة الاستهلاك' : 'Consumption Value'] || 0), 0),
          count: rows.length,
        });
      } else if (reportType === 'raw_material_current_cost') {
        // A single operational source: signed warehouse balances + published current cost.
        // Do not display FIFO-derived figures alongside canonical current cost.
        const allRows = await loadCurrentRawStockRows(reportBranches.map(branch => branch.id));
        const grouped = new Map<string, { branchId: string; name: string; quantity: number; value: number; unitCost: number; source: string }>();
        for (const r of allRows) {
          const key = String(r.branch_id) + ':' + String(r.item_id);
          const item = grouped.get(key) || {
            branchId: String(r.branch_id), name: String(r.item_name || ''),
            quantity: 0, value: 0, unitCost: Number(r.unit_cost || 0), source: String(r.cost_source || ''),
          };
          item.quantity += Number(r.quantity || 0);
          item.value += Number(r.current_stock_value || 0);
          grouped.set(key, item);
        }
        const rows = [...grouped.values()].map(item => withBranch(item.branchId, {
          [lang === 'ar' ? 'الخامة' : 'Raw Material']: item.name,
          [lang === 'ar' ? 'الكمية الحالية' : 'Current Qty']: item.quantity,
          [lang === 'ar' ? 'تكلفة الوحدة المعتمدة' : 'Canonical Unit Cost']: item.unitCost,
          [lang === 'ar' ? 'قيمة المخزون الحالية' : 'Current Inventory Value']: item.value,
          [lang === 'ar' ? 'مصدر التكلفة' : 'Cost Source']: item.source,
        }));
        setData(rows);
        setSummary({
          total: [...grouped.values()].reduce((sum, row) => sum + row.value, 0),
          count: rows.length,
        });
      } else if (reportType === 'raw_material_financial') {
        const targetBranches = reportBranches;
        const results = await recordedBranchResults(targetBranches, async (branch) => {
          const result = await reporting.getRawMaterialFinancialReport({
            p_branch_id: branch.id,
            p_from_date: allowed.from,
            p_to_date: allowed.to,
          });
          const report = 'raw_material_financial';
          const payload = requireFinancialReport(result, report, branch.id);
          return {
            branchId: branch.id,
            summary: requireCompleteReportRow(payload.summary, report, branch.id, {
              numbers: ['opening_inventory_value', 'purchases_value', 'net_sales', 'sales_consumption_value',
                'closing_inventory_value', 'gross_profit', 'food_cost_pct'],
            }),
            rows: requireCompleteReportRows(payload.rows, report, branch.id, {
              text: ['raw_material_id', 'raw_material_name'],
              numbers: ['opening_quantity', 'opening_value', 'purchase_quantity', 'purchase_value',
                'sales_consumption_quantity', 'sales_consumption_value', 'closing_quantity', 'closing_value'],
            }),
          };
        });
        if (!current()) return;
        const rows = results.flatMap(({ branchId, summary: financial, rows: rawRows }) => {
          const summaryRow = withBranch(branchId, {
            [lang === 'ar' ? 'الخامة' : 'Raw Material']: lang === 'ar' ? 'إجمالي الفترة' : 'Period Total',
            [lang === 'ar' ? 'قيمة أول المدة' : 'Opening Value']: Number(financial.opening_inventory_value || 0),
            [lang === 'ar' ? 'قيمة المشتريات' : 'Purchase Value']: Number(financial.purchases_value || 0),
            [lang === 'ar' ? 'صافي المبيعات' : 'Net Sales']: Number(financial.net_sales || 0),
            [lang === 'ar' ? 'قيمة استهلاك المبيعات' : 'Sales Consumption Value']: Number(financial.sales_consumption_value || 0),
            [lang === 'ar' ? 'قيمة آخر المدة' : 'Closing Value']: Number(financial.closing_inventory_value || 0),
            [lang === 'ar' ? 'مجمل الربح' : 'Gross Profit']: Number(financial.gross_profit || 0),
            [lang === 'ar' ? 'نسبة تكلفة الخامات %' : 'Food Cost %']: Number(financial.food_cost_pct || 0),
          });
          const detailRows = rawRows.map((row) => withBranch(branchId, {
            [lang === 'ar' ? 'الخامة' : 'Raw Material']: row.raw_material_name || '-',
            [lang === 'ar' ? 'الوحدة' : 'Unit']: row.unit_name || '',
            [lang === 'ar' ? 'كمية أول المدة' : 'Opening Qty']: Number(row.opening_quantity || 0),
            [lang === 'ar' ? 'قيمة أول المدة' : 'Opening Value']: Number(row.opening_value || 0),
            [lang === 'ar' ? 'كمية المشتريات' : 'Purchase Qty']: Number(row.purchase_quantity || 0),
            [lang === 'ar' ? 'قيمة المشتريات' : 'Purchase Value']: Number(row.purchase_value || 0),
            [lang === 'ar' ? 'كمية استهلاك المبيعات' : 'Sales Consumption Qty']: Number(row.sales_consumption_quantity || 0),
            [lang === 'ar' ? 'قيمة استهلاك المبيعات' : 'Sales Consumption Value']: Number(row.sales_consumption_value || 0),
            [lang === 'ar' ? 'كمية آخر المدة' : 'Closing Qty']: Number(row.closing_quantity || 0),
            [lang === 'ar' ? 'قيمة آخر المدة' : 'Closing Value']: Number(row.closing_value || 0),
          }));
          return [summaryRow, ...detailRows];
        });
        setData(rows);
        setSummary({
          total: results.reduce((sum, result) => sum + Number(result.summary.net_sales || 0), 0),
          count: results.reduce((sum, result) => sum + result.rows.length, 0),
        });
      } else if (reportType === 'sales_component_reconciliation') {
        const targetBranches = reportBranches;
        const results = await recordedBranchResults(targetBranches, async (branch) => {
          const result = await reporting.getSalesComponentReconciliationReport({
            p_branch_id: branch.id,
            p_from_date: allowed.from,
            p_to_date: allowed.to,
          });
          const report = 'sales_component_reconciliation';
          const payload = requireFinancialReport(result, report, branch.id);
          return {
            branchId: branch.id,
            summary: requireCompleteReportRow(payload.summary, report, branch.id, {
              numbers: ['theoretical_quantity', 'actual_quantity', 'theoretical_value', 'actual_value',
                'value_difference', 'theoretical_food_cost_pct', 'actual_food_cost_pct', 'mismatched_raws',
                'unmatched_sale_rows', 'componentless_products'],
            }),
            rows: requireCompleteReportRows(payload.rows, report, branch.id, {
              text: ['raw_material_id', 'raw_material_name', 'price_source', 'status'],
              numbers: ['product_count', 'theoretical_quantity', 'actual_quantity', 'quantity_difference',
                'compare_unit_cost', 'theoretical_value', 'actual_value', 'value_difference', 'variance_pct'],
            }),
          };
        });
        if (!current()) return;
        const rows = results.flatMap(({ branchId, summary: reconciliation, rows: rawRows }) => {
          const summaryRow = withBranch(branchId, {
            [lang === 'ar' ? 'الخامة' : 'Raw Material']: lang === 'ar' ? 'إجمالي الفترة' : 'Period Total',
            [lang === 'ar' ? 'عدد المنتجات' : 'Products']: '',
            [lang === 'ar' ? 'الاستهلاك النظري كمية' : 'Theoretical Qty']: Number(reconciliation.theoretical_quantity || 0),
            [lang === 'ar' ? 'الاستهلاك الفعلي كمية' : 'Actual Qty']: Number(reconciliation.actual_quantity || 0),
            [lang === 'ar' ? 'فرق الكمية' : 'Qty Difference']: Number(reconciliation.theoretical_quantity || 0) - Number(reconciliation.actual_quantity || 0),
            [lang === 'ar' ? 'تكلفة الوحدة للمقارنة' : 'Comparison Unit Cost']: '',
            [lang === 'ar' ? 'قيمة الاستهلاك النظري' : 'Theoretical Value']: Number(reconciliation.theoretical_value || 0),
            [lang === 'ar' ? 'قيمة الاستهلاك الفعلي' : 'Actual Value']: Number(reconciliation.actual_value || 0),
            [lang === 'ar' ? 'فرق القيمة' : 'Value Difference']: Number(reconciliation.value_difference || 0),
            [lang === 'ar' ? 'نسبة الفرق %' : 'Variance %']: Number(reconciliation.theoretical_value || 0) !== 0
              ? Number(reconciliation.value_difference || 0) / Number(reconciliation.theoretical_value || 0) * 100
              : 0,
            [lang === 'ar' ? 'مصدر التسعير' : 'Price Source']: lang === 'ar'
              ? `نظري ${formatPercent(Number(reconciliation.theoretical_food_cost_pct || 0), 2)} / فعلي ${formatPercent(Number(reconciliation.actual_food_cost_pct || 0), 2)}`
              : `Theo ${formatPercent(Number(reconciliation.theoretical_food_cost_pct || 0), 2)} / Actual ${formatPercent(Number(reconciliation.actual_food_cost_pct || 0), 2)}`,
            [lang === 'ar' ? 'الحالة' : 'Status']: lang === 'ar'
              ? `فروق خامات: ${Number(reconciliation.mismatched_raws || 0)} · بنود غير قابلة للمطابقة: ${Number(reconciliation.unmatched_sale_rows || 0)} · منتجات بلا مكونات: ${Number(reconciliation.componentless_products || 0)}`
              : `Raw mismatches: ${Number(reconciliation.mismatched_raws || 0)} · Unmatched sale rows: ${Number(reconciliation.unmatched_sale_rows || 0)} · Products without components: ${Number(reconciliation.componentless_products || 0)}`,
          });
          const detailRows = rawRows.map((row) => withBranch(branchId, {
            [lang === 'ar' ? 'الخامة' : 'Raw Material']: row.raw_material_name || '-',
            [lang === 'ar' ? 'عدد المنتجات' : 'Products']: Number(row.product_count || 0),
            [lang === 'ar' ? 'الاستهلاك النظري كمية' : 'Theoretical Qty']: Number(row.theoretical_quantity || 0),
            [lang === 'ar' ? 'الاستهلاك الفعلي كمية' : 'Actual Qty']: Number(row.actual_quantity || 0),
            [lang === 'ar' ? 'فرق الكمية' : 'Qty Difference']: Number(row.quantity_difference || 0),
            [lang === 'ar' ? 'تكلفة الوحدة للمقارنة' : 'Comparison Unit Cost']: Number(row.compare_unit_cost || 0),
            [lang === 'ar' ? 'قيمة الاستهلاك النظري' : 'Theoretical Value']: Number(row.theoretical_value || 0),
            [lang === 'ar' ? 'قيمة الاستهلاك الفعلي' : 'Actual Value']: Number(row.actual_value || 0),
            [lang === 'ar' ? 'فرق القيمة' : 'Value Difference']: Number(row.value_difference || 0),
            [lang === 'ar' ? 'نسبة الفرق %' : 'Variance %']: Number(row.variance_pct || 0),
            [lang === 'ar' ? 'مصدر التسعير' : 'Price Source']: row.price_source || '',
            [lang === 'ar' ? 'الحالة' : 'Status']: row.status || '',
          }));
          return [summaryRow, ...detailRows];
        });
        setData(rows);
        setSummary({
          total: results.reduce((sum, result) => sum + Number(result.summary.theoretical_value || 0), 0),
          count: results.reduce((sum, result) => sum + Number(result.summary.mismatched_raws || 0), 0),
        });
      } else if (reportType === 'production_waste') {
        const waste = await loadWasteRows({
          branchId: effectiveBranchFilter || null,
          branchIds: reportBranchIds,
          fromTs,
          toExclusiveTs,
        });
        const rows = waste.map((row: Record<string, unknown>) => {
          const warehouse = row.warehouse as { name?: string } | null;
          return withBranch(row.branch_id, {
            [lang === 'ar' ? 'الصنف' : 'Item']: row.product_name_snapshot || row.raw_material_name_snapshot || row.inventory_unit_name_snapshot || (lang === 'ar' ? 'الاسم غير مسجل تاريخيًا' : 'Historical name not recorded'),
            [lang === 'ar' ? 'التاريخ' : 'Date']: formatDate(row.created_at as string, lang),
            [lang === 'ar' ? 'الكمية' : 'Quantity']: Number(row.quantity || 0),
            [lang === 'ar' ? 'تكلفة الوحدة' : 'Unit Cost']: Number(row.unit_cost || 0),
            [lang === 'ar' ? 'التكلفة الإجمالية' : 'Total Cost']: Number(row.total_cost || 0),
            [lang === 'ar' ? 'السبب' : 'Reason']: row.reason || '-',
            [lang === 'ar' ? 'المستودع' : 'Warehouse']: warehouse?.name || '-',
          });
        });
        setData(rows);
        setSummary({ total: rows.reduce((sum, row) => sum + Number(row[lang === 'ar' ? 'التكلفة الإجمالية' : 'Total Cost'] || 0), 0), count: rows.length });
      }
    } catch (cause) {
      if (!current()) return;
      // Never expose prior-branch data or misleading partial financial totals.
      const failure = classifyReportFailure(cause, reportBranchIds);
      setReportFailure(failure);
      if (import.meta.env.DEV) console.warn('[ReportsPage] Failed to load report', { type: reportType, kind: failure.kind, code: failure.code });
      setData([]);
      setSummary({ total: 0, count: 0 });
      setReportError(true);
    } finally {
      if (current()) setLoading(false);
    }
  }

  useEffect(() => {
    if (loading || !data.length || initialScroll.current === undefined) return;
    const position = initialScroll.current;
    initialScroll.current = undefined;
    const frame = requestAnimationFrame(() => window.scrollTo(0, position));
    return () => cancelAnimationFrame(frame);
  }, [loading, data.length]);

  const openSourceSale = (saleId: string) => {
    if (standalone && user?.id) {
      stashReportReturnView(returnKey, {
        ...appliedReport.current, search: tableSearch, sort: tableSort, sortDirection: tableSortDirection,
        page: tablePage, pageSize: tablePageSize, scrollY: window.scrollY,
      });
    }
    navigate(`${APP_ROUTES.sales}?saleId=${encodeURIComponent(saleId)}`);
  };

  const changeSort = (column: string) => {
    setTableSortDirection((previous) => tableSort === column ? (previous === 'asc' ? 'desc' : 'asc') : 'asc');
    setTableSort(column);
    setTablePage(1);
  };

  const exportExcelOutput = (detail = false) => {
    if (!exportAllowed || loading || reportError || columns.length === 0 || exportJob.current) return;
    if (productScopePending || (productGrouped && !detail && !groupedOutput)) return;
    setExportMenuOpen(false);
    const controller = new AbortController();
    exportJob.current = controller;
    const excelProfile = getReportExcelProfile(reportType, lang as 'ar' | 'en');
    const totalRow = reportType === 'financial_reconciliation'
      ? {
        [lang === 'ar' ? 'صافي المبيعات' : 'Net Sales']: summary.total,
        [lang === 'ar' ? 'عدد الفروق' : 'Mismatch Count']: summary.count,
      }
      : {
        [lang === 'ar' ? 'الإجمالي' : 'Total']: summary.total,
        [lang === 'ar' ? 'عدد السجلات' : 'Record Count']: summary.count,
      };
    if (productGrouped && !detail && groupedOutput && productPivot) {
      const numericColumns = groupedOutput.headers.slice(1);
      void exportReportInBackground({
        data: groupedOutput.data, columns: groupedOutput.headers, totalRow: groupedOutput.totalRow,
        filename: reportType === 'inventory' ? `report_inventory_grouped_${inventoryAsOf.slice(0,10)}` : `report_${reportType}_grouped_${appliedReport.current.from}_${appliedReport.current.to}`,
        title: productGroupedTitle, sheetName: lang === 'ar' ? 'التجميع' : 'Grouped', subtitle: productGroupedSubtitle,
        currencyColumns: productPivot.measure === REPORT_ROW_COUNT ? [] : numericColumns,
        integerColumns: productPivot.measure === REPORT_ROW_COUNT ? numericColumns : [],
        sourceNote: productGroupedSource, lang,
      }, controller.signal).catch(() => {
        if (!controller.signal.aborted) show(lang === 'ar' ? 'تعذّر تجهيز ملف Excel. جرّب مرة أخرى أو استخدم CSV.' : 'Could not prepare the Excel file. Try again or use CSV.', 'error');
      }).finally(() => { if (exportJob.current === controller) exportJob.current = null; });
      return;
    }
    void exportReportInBackground({
      data: projectReportColumns(presentedRows, columns),
      filename: reportType === 'inventory' ? `report_inventory${detail ? '_detail' : ''}_${inventoryAsOf.slice(0,10)}` : `report_${reportType}${detail ? '_detail' : ''}_${appliedReport.current.from}_${appliedReport.current.to}`,
      sheetName: (reportTypes.find((row) => row.key === reportType)?.label ?? reportType).slice(0, 31),
      title: reportTypes.find((row) => row.key === reportType)?.label ?? reportType,
      subtitle: reportType === 'inventory' ? inventorySubtitle : `${reportBranchLabel} — ${appliedReport.current.from} — ${appliedReport.current.to}`,
      totalRow: standalone && !detail && !showAnalysis ? listFooterRow : reportType === 'inventory' || tableSearch.trim() || (reportType === 'sales_by_product' && reportBranchIds.length !== 1) ? undefined : totalRow,
      currencyColumns: reportType === 'inventory' ? [inventoryValueKey] : moneyKeys,
      integerColumns: excelProfile.integerColumns,
      columns,
      columnWidths: excelProfile.columnWidths,
      sourceNote: reportType === 'inventory' ? inventorySource : reportType === 'sales_by_product' && appliedReport.current.filters.recorded_modifier_combinations ? modifierSourceNote : excelProfile.sourceNote,
      lang,
    }, controller.signal).catch(() => {
      if (!controller.signal.aborted) show(lang === 'ar' ? 'تعذّر تجهيز ملف Excel. جرّب مرة أخرى أو استخدم CSV.' : 'Could not prepare the Excel file. Try again or use CSV.', 'error');
    }).finally(() => {
      if (exportJob.current === controller) exportJob.current = null;
    });
  };
  const exportCSVOutput = (detail = false) => {
    if (!exportAllowed || loading || reportError || columns.length === 0) return;
    if (productScopePending || (productGrouped && !detail && !groupedOutput)) return;
    setExportMenuOpen(false);
    const period = reportType === 'inventory' ? inventoryAsOf.slice(0,10) : `${appliedReport.current.from}_${appliedReport.current.to}`;
    if (productGrouped && !detail && groupedOutput) {
      downloadCSV([...groupedOutput.data, groupedOutput.totalRow], `report_${reportType}_grouped_${period}`);
      return;
    }
    const rows = projectReportColumns(presentedRows, columns);
    downloadCSV(standalone && !detail && !showAnalysis && listFooterRow ? [...rows, listFooterRow] : rows, `report_${reportType}${detail ? '_detail' : ''}_${period}`);
  };

  const reportTypes: { key: ReportType; label: string; icon: React.ReactNode }[] = [
    { key: 'sales', label: t('salesReport'), icon: <TrendingUp className="w-4 h-4" /> },
    { key: 'sales_by_payment', label: t('salesByPayment'), icon: <CreditCard className="w-4 h-4" /> },
    { key: 'sales_by_employee', label: t('salesByEmployee'), icon: <Users className="w-4 h-4" /> },
    { key: 'sales_by_product', label: t('salesByProduct'), icon: <Package className="w-4 h-4" /> },
    { key: 'detailed_invoices', label: t('detailedInvoices'), icon: <List className="w-4 h-4" /> },
    { key: 'purchases', label: t('purchasesReport'), icon: <ShoppingCart className="w-4 h-4" /> },
    { key: 'expenses', label: t('expensesReport'), icon: <Receipt className="w-4 h-4" /> },
    { key: 'profit', label: t('profitReport'), icon: <BarChart3 className="w-4 h-4" /> },
    { key: 'inventory', label: t('inventoryReport'), icon: <Package className="w-4 h-4" /> },
    { key: 'low_stock', label: t('lowStockReport'), icon: <AlertTriangle className="w-4 h-4" /> },
    { key: 'cashier_performance', label: t('cashierPerformanceReport'), icon: <UserCheck className="w-4 h-4" /> },
    { key: 'returns', label: t('returnsReport'), icon: <RotateCcw className="w-4 h-4" /> },
    { key: 'production_waste', label: t('productionWasteReport'), icon: <Trash2 className="w-4 h-4" /> },
  ];
  if (can('reports.costing') || canFinancial) {
    reportTypes.push(
      { key: 'raw_material_consumption', label: lang === 'ar' ? 'حركة واستهلاك الخامات' : 'Raw Material Consumption', icon: <Layers className="w-4 h-4" /> },
      { key: 'raw_material_current_cost', label: lang === 'ar' ? 'تكلفة الخامات الحالية' : 'Current Raw Material Cost', icon: <Package className="w-4 h-4" /> },
      { key: 'sales_component_reconciliation', label: lang === 'ar' ? 'مطابقة المبيعات مع استهلاك المكونات' : 'Sales vs Component Consumption', icon: <BarChart3 className="w-4 h-4" /> },
    );
  }
  if (canFinancial) {
    reportTypes.push({
      key: 'raw_material_financial',
      label: lang === 'ar' ? 'التقرير المالي للخامات والمبيعات' : 'Raw Material Financial Report',
      icon: <BarChart3 className="w-4 h-4" />,
    });
    reportTypes.push({
      key: 'daily_closing_range',
      label: lang === 'ar' ? 'حركة الأيام وطرق الدفع' : 'Daily Closing & Payments',
      icon: <CreditCard className="w-4 h-4" />,
    });
    reportTypes.push({
      key: 'financial_reconciliation',
      label: lang === 'ar' ? 'المطابقة المالية' : 'Financial Reconciliation',
      icon: <CreditCard className="w-4 h-4" />,
    });
  }

  // A translated label is not a unit. The report-specific export schema
  // already identifies integer columns: in cashier performance "المرتجعات"
  // is a number of invoices, while daily closing reports actual money.
  const integerKeys = getReportExcelProfile(reportType, lang as 'ar' | 'en').integerColumns;
  const cashierCountKeys = additiveReportCountKeys(reportType, lang as 'ar' | 'en');
  const moneyKeys = [
    // The sales list exposes the actual recorded sales amounts, not the legacy export-profile aliases.
    ...(reportType === 'sales' ? (lang === 'ar'
      ? ['قبل الخصم والضريبة', 'الخصم', 'الضريبة', 'إجمالي الفاتورة', 'المدفوع', 'صافي التحصيل']
      : ['Subtotal', 'Discount', 'Tax', 'Invoice Total', 'Paid', 'Net Collection']) : []),
    lang === 'ar' ? 'الإجمالي' : 'Total', lang === 'ar' ? 'المبلغ' : 'Amount',
    lang === 'ar' ? 'الإجمالي الأصلي' : 'Original Total', lang === 'ar' ? 'المرتجع' : 'Refunded',
    lang === 'ar' ? 'صافي المبيعات' : 'Net Sales', lang === 'ar' ? 'مرتجع المشتريات' : 'Returned',
    lang === 'ar' ? 'صافي المشتريات' : 'Net Purchases', lang === 'ar' ? 'صافي المدفوع' : 'Net Paid',
    lang === 'ar' ? 'صافي الإيراد' : 'Net Revenue', lang === 'ar' ? 'صافي البنود المسجل' : 'Recorded Line Net', lang === 'ar' ? 'تكلفة البضاعة المباعة' : 'COGS',
    lang === 'ar' ? 'مجمل الربح' : 'Gross Profit', lang === 'ar' ? 'المصروفات' : 'Expenses',
    lang === 'ar' ? 'صافي الربح' : 'Net Profit', lang === 'ar' ? 'صافي الفاتورة' : 'Net Total', lang === 'ar' ? 'صافي الفاتورة' : 'Net Sale',
    lang === 'ar' ? 'متوسط الفاتورة' : 'Avg Invoice', lang === 'ar' ? 'متوسط الفاتورة' : 'Avg Order',
    lang === 'ar' ? 'تكلفة الاستهلاك' : 'Consumption Cost', lang === 'ar' ? 'تكلفة المكونات' : 'Component Cost',
    lang === 'ar' ? 'سعر البيع' : 'Sale Price', lang === 'ar' ? 'الهامش' : 'Margin',
    lang === 'ar' ? 'تكلفة الوحدة' : 'Unit Cost', lang === 'ar' ? 'التكلفة الإجمالية' : 'Total Cost',
    lang === 'ar' ? 'المبلغ المرتجع' : 'Refunded Amount',
    lang === 'ar' ? 'كاش' : 'Cash', lang === 'ar' ? 'كارت' : 'Card',
    lang === 'ar' ? 'تحويل' : 'Transfer', lang === 'ar' ? 'بنك تاريخي غير مصنف' : 'Legacy Bank',
    lang === 'ar' ? 'آجل' : 'Credit', lang === 'ar' ? 'آجل — مستحق من العميل' : 'Credit — Customer outstanding', lang === 'ar' ? 'حركة الخزنة' : 'Cash GL',
    lang === 'ar' ? 'حركة البنك' : 'Bank GL', lang === 'ar' ? 'فرق الخزنة' : 'Cash Difference',
    lang === 'ar' ? 'فرق البنك' : 'Bank Difference',
    lang === 'ar' ? 'قيمة الاستهلاك' : 'Consumption Value',
    lang === 'ar' ? 'قيمة أول المدة' : 'Opening Value',
    lang === 'ar' ? 'قيمة المشتريات' : 'Purchase Value',
    lang === 'ar' ? 'قيمة استهلاك المبيعات' : 'Sales Consumption Value',
    lang === 'ar' ? 'قيمة آخر المدة' : 'Closing Value',
    lang === 'ar' ? 'قيمة المخزون الحالية' : 'Current Inventory Value',
    lang === 'ar' ? 'تكلفة الوحدة الحالية FIFO' : 'Current FIFO Unit Cost',
    lang === 'ar' ? 'آخر تكلفة معتمدة' : 'Latest Authoritative Cost',
    lang === 'ar' ? 'إجمالي المبيعات' : 'Gross Sales',
    lang === 'ar' ? 'الخصومات' : 'Discounts',
    lang === 'ar' ? 'الضرائب' : 'Taxes',
    lang === 'ar' ? 'المرتجعات' : 'Returns',
    lang === 'ar' ? 'طرق دفع أخرى' : 'Other Payment',
    lang === 'ar' ? 'مشتريات كاش' : 'Cash Purchases',
    lang === 'ar' ? 'صافي كاش بعد المنصرف' : 'Cash After Outflows',
    lang === 'ar' ? 'تكلفة الوحدة للمقارنة' : 'Comparison Unit Cost',
    lang === 'ar' ? 'قيمة الاستهلاك النظري' : 'Theoretical Value',
    lang === 'ar' ? 'قيمة الاستهلاك الفعلي' : 'Actual Value',
    lang === 'ar' ? 'فرق القيمة' : 'Value Difference',
  ].filter(key => !integerKeys.includes(key));

  const summaryPresentation = reportType === 'sales_by_product' && appliedReport.current.filters.recorded_modifier_combinations
    ? { totalLabel: lang === 'ar' ? 'صافي البنود المسجل' : 'Recorded Line Net', countLabel: lang === 'ar' ? 'المجموعات' : 'Groups', totalIsQuantity: false, note: undefined }
    : reportSummaryPresentation(reportType, lang === 'ar' ? 'ar' : 'en');
  const hasRealSubtotal = reportType !== 'daily_closing_range' || data.some(row => isRecordedNumber(row[lang === 'ar' ? 'صافي المبيعات' : 'Net Sales']));
  const canShowAvailableSubtotal = hasRealSubtotal && data.length > 0 && (summaryPresentation.totalIsQuantity
    || reportBranchIds.every(id => (effectiveSettings(id)?.currency || currency) === currency));
  const showDate = !lockDateRange && DATE_DRIVEN_REPORTS.has(reportType);
  const allColumns = orderReportColumns(data.length > 0 ? Object.keys(data[0]) : [], columnOrder);
  const columns = visibleColumns ? allColumns.filter((column) => visibleColumns.includes(column)) : allColumns;
  const hiddenCount = visibleColumns ? allColumns.length - columns.length : 0;
  const groupDimensions = reportPivotDimensions(presentedRows, columns);
  const canAnalyze = !loading && !reportError && presentedRows.length > 0 && groupDimensions.length > 0;
  const showAnalysis = analysisView !== 'list' && canAnalyze && (!standalone || groupDimensions.includes(groupBy));
  const allDefault = lang === 'ar' ? 'الكل' : 'All';
  const orderTypeLabels: Record<string, string> = { dine_in: t('dineIn'), takeaway: t('takeaway'), delivery: t('delivery'), drive_thru: t('driveThru') };
  const paymentMethodLabels: Record<string, string> = { cash: t('cash'), card: t('card'), transfer: t('transfer'), credit: t('credit') };
  const statusLabels: Record<string, string> = {
    completed: t('statusCompleted'), returned: lang === 'ar' ? 'مرتجع' : 'Returned', refunded: t('refunded'),
    cancelled: t('statusCancelled'), pending: t('statusPending'),
  };

  const filterLabel = (dim: ReportFilterKey): string => {
    const labels: Record<ReportFilterKey, string> = {
      warehouse: t('filterByWarehouse'), cashier: t('filterByCashier'), customer: t('filterByCustomer'),
      supplier: t('filterBySupplier'), buyer: t('filterByBuyer'), product: t('filterByProduct'),
      category: t('filterByCategory'), order_type: t('filterByOrderType'), payment_method: t('filterByPaymentMethod'),
      table: t('filterByTable'), status: t('filterByStatus'),
    };
    return labels[dim];
  };

  const allLabel = (dim: ReportFilterKey): string => {
    const labels: Partial<Record<ReportFilterKey, string>> = {
      warehouse: t('allWarehouses'), customer: t('allCustomers'), supplier: t('allSuppliers'), product: t('allProducts'),
      category: t('allCategories'), order_type: t('allOrderTypes'), payment_method: t('allPaymentMethods'),
      status: t('allStatuses'), table: t('allTables'),
    };
    return labels[dim] || allDefault;
  };

  const filterOptions = (dim: ReportFilterKey): { value: string; label: string }[] => {
    const name = (value: string, english: string | null) => (lang === 'ar' ? value : (english || value));
    switch (dim) {
      case 'order_type': return [...ORDER_TYPE_OPTIONS, 'car', 'quick', 'other'].map((value) => ({ value, label: orderTypeLabels[value] || value }));
      case 'payment_method': return PAYMENT_METHOD_OPTIONS.map((value) => ({ value, label: paymentMethodLabels[value] || value }));
      case 'status': return SALE_STATUS_OPTIONS.map((value) => ({ value, label: statusLabels[value] || value }));
      case 'warehouse': return options.warehouses.map((warehouse) => ({ value: warehouse.id, label: warehouse.name }));
      case 'cashier':
      case 'buyer': return options.cashiers.map((user) => ({ value: user.id, label: user.full_name || user.email || '' }));
      case 'customer': return options.customers.map((customer) => ({ value: customer.id, label: name(customer.name, customer.name_en) }));
      case 'supplier': return options.suppliers.map((supplier) => ({ value: supplier.id, label: name(supplier.name, supplier.name_en) }));
      case 'product': return options.products.map((product) => ({ value: product.id, label: name(product.name, product.name_en) }));
      case 'category': return reportType === 'expenses'
        ? options.expenseCategories.map((category) => ({ value: category, label: category }))
        : options.categories.map((category) => ({ value: category.id, label: name(category.name, category.name_en) }));
      case 'table': return options.tables.map((table) => ({ value: table.id, label: table.name }));
    }
  };

  // Aggregate only columns whose values are additive across report rows.
  const desktopReportPresentation = useDesktopPresentation(true);
  const reportRowsRef = useTableViewport(!loading && presentedRows.length > 0 && !showAnalysis);
  const nonAdditiveMoneyColumns = new Set([
    'متوسط الفاتورة', 'Avg Invoice', 'Avg Order', 'سعر البيع', 'Sale Price', 'الهامش', 'Margin',
    'تكلفة الوحدة', 'Unit Cost', 'تكلفة الوحدة الحالية FIFO', 'Current FIFO Unit Cost',
    'آخر تكلفة معتمدة', 'Latest Authoritative Cost', 'تكلفة الوحدة للمقارنة', 'Comparison Unit Cost',
  ]);
  const inventoryValueKey = lang === 'ar' ? 'قيمة الرصيد الحالية' : 'Current stock value';
  const inventoryCurrencyKey = lang === 'ar' ? 'العملة الحالية' : 'Current currency';
  const inventoryCurrencies = new Set(presentedRows.map(row => row[inventoryCurrencyKey]));
  const inventoryPivotCurrency = reportType === 'inventory' && reportBranchIds.length === 1 && inventoryCurrencies.size === 1
    && typeof presentedRows[0]?.[inventoryCurrencyKey] === 'string' ? String(presentedRows[0][inventoryCurrencyKey]) : null;
  const totalsByColumn = new Map(columns.flatMap((key) => {
    const isCount = cashierCountKeys.has(key);
    // These reports already contain a source summary row followed by detail.
    // Adding both would double count the same movements.
    if (reportType === 'raw_material_financial' || reportType === 'sales_component_reconciliation') return [];
    const isInventoryValue = reportType === 'inventory' && key === inventoryValueKey && inventoryCostAllowed && inventoryPivotCurrency !== null;
    if (reportBranchIds.length !== 1 || (!isCount && !isInventoryValue && (!moneyKeys.includes(key) || nonAdditiveMoneyColumns.has(key)))) return [];
    const values = presentedRows.map((row) => row[key]);
    if (!values.length || !values.every((value): value is number => typeof value === 'number' && Number.isFinite(value)
      && (!isCount || (Number.isSafeInteger(value) && value >= 0)))) return [];
    const sum = values.reduce((total, value) => total + value, 0);
    return !Number.isFinite(sum) || (isCount && !Number.isSafeInteger(sum)) ? [] : [[key, sum] as const];
  }));
  const quantityTotals = reportBranchIds.length === 1 ? sameUnitQuantityTotals(reportType, lang as 'ar' | 'en', presentedRows, columns) : new Map<string, number>();
  const listTotals = new Map([...totalsByColumn, ...quantityTotals]);
  const formatReportTotal = (value: number, key: string) => quantityTotals.has(key)
    ? value.toLocaleString('en-US', { maximumFractionDigits: 6 }) : cashierCountKeys.has(key)
    ? value.toLocaleString('en-US') : formatFinancialCurrency(value, key === inventoryValueKey && inventoryPivotCurrency ? inventoryPivotCurrency : currency, lang);
  const reportTotalLabel = lang === 'ar' ? 'إجمالي النتائج المعروضة' : 'Filtered results total';
  const footerLabelKey = columns.find(key => !listTotals.has(key));
  const listFooterRow = listTotals.size ? Object.fromEntries(columns.filter(key => listTotals.has(key) || key === footerLabelKey).map(key => [key, listTotals.get(key) ?? reportTotalLabel])) : undefined;

  // Keep raw canonical dimensions for filtering, sorting, grouping and export.
  // Only their visible labels are localized.
  const formatReportDimensionLabel = (key: string, value: string): string => {
    if (['طريقة الدفع', 'Payment Method'].includes(key)) return paymentMethodLabels[value] || value;
    if (['الحالة', 'Status'].includes(key)) return statusLabels[value] || value;
    if (['نوع الطلب', 'Order Type'].includes(key)) {
      const additional: Record<string, string> = {quick:t('quick'), car:lang === 'ar' ? 'السيارة' : 'Car', other:lang === 'ar' ? 'أخرى' : 'Other'};
      return orderTypeLabels[value] || additional[value] || value;
    }
    return value;
  };

  // The existing label-based pivot is the only grouped result we claim here.
  // In particular, retaining the single-branch monetary guard above avoids
  // combining currencies based only on current branch settings.
  const productGrouped = standalone && (reportType === 'sales_by_product' || reportType === 'inventory') && showAnalysis;
  const productPivot = productGrouped ? prepareReportPivotOutput(presentedRows, columns, totalsByColumn,
    { row: groupBy, column: productPivotColumn, measure: productPivotMeasure }, lang === 'ar', formatReportDimensionLabel) : null;
  const groupedOutput = productPivot?.output ?? null;
  const productGroupedTitle = reportType === 'inventory' ? (lang === 'ar' ? 'أرصدة المخزون الحالية — التجميع' : 'Current inventory levels — Grouped') : (lang === 'ar' ? 'مبيعات الأصناف — التجميع' : 'Product sales — Grouped');
  const inventorySubtitle = `${reportBranchIds.map(branchNameById).join(' / ')} — ${lang==='ar'?'قراءة الأرصدة الحالية':'Current snapshot read'}: ${inventoryAsOf}${appliedReport.current.filters.warehouse ? ` — ${lang==='ar'?'المستودع':'Warehouse'}: ${options.warehouses.find(w=>w.id===appliedReport.current.filters.warehouse)?.name??appliedReport.current.filters.warehouse}` : ''}${tableSearch.trim()? ` — ${lang==='ar'?'البحث':'Search'}: ${tableSearch.trim()}`:''}`;
  const inventorySource = inventoryViewAllowed
    ? (lang==='ar'?'أرصدة حالية مسجلة حسب الفرع والمخزن والصنف. القيم بالتكلفة الحالية المسجلة إن كانت متاحة ومصرحًا بها، وليست تقييمًا محاسبيًا تاريخيًا. لا تجمع كميات الوحدات المختلفة أو قيم الفروع.':'Current recorded warehouse balances by branch and item. Values use authorized recorded current cost where available, not historical accounting valuation. No totals across incompatible units or branch currencies.')
    : (lang==='ar'?'نطاق عرض التقرير القديم: أرصدة الخامات ووحدات المخزون المتاحة حسب صلاحياتك فقط. لا تجمع كميات الوحدات المختلفة.':'Legacy report visibility: raw material and inventory-unit balances available under your permissions only. No totals across incompatible units.');
  const productGroupedSubtitle = reportType === 'inventory' ? inventorySubtitle : `${reportBranchIds.map(branchNameById).join(' / ')} — ${appliedReport.current.from} — ${appliedReport.current.to}${tableSearch.trim() ? ` — ${lang === 'ar' ? 'البحث' : 'Search'}: ${tableSearch.trim()}` : ''}`;
  const productGroupedSource = reportType === 'inventory' ? inventorySource : appliedReport.current.filters.recorded_modifier_combinations ? modifierSourceNote
    : lang === 'ar' ? 'صافي مبلغ الفاتورة بعد المرتجعات، بما في ذلك الضرائب والرسوم المسجلة، موزع على الأصناف. التجميع حسب التسميات الظاهرة لجميع نتائج البحث المصرح بها؛ لا يعرض صافي المبيعات قبل الضريبة أو التكلفة أو الربح.'
      : 'Invoice net after returns, including recorded tax and charges, allocated to products. Grouped by displayed labels over all authorized matching results; excludes separate pre-tax net sales, cost and profit metrics.';
  const productScopePending = (reportType === 'sales_by_product' && productResultScope.current !== activeReportScope.current) || (reportType === 'inventory' && inventoryResultScope.current !== inventoryScope);
  const groupOutputUnavailable = productScopePending || (productGrouped && !groupedOutput);

  const isCurrentSavedClose = (source: ClosedDaySource | null): source is ClosedDaySource =>
    !!source && canInspectSavedClose && reportType==='daily_closing_range' && !loading
      && source.scope===activeReportScope.current && source.request===generation.current && reportBranchSet.has(source.branchId);
  const activeSavedClose = isCurrentSavedClose(closedDaySource) ? closedDaySource : null;

  const renderReportCell = (row: Record<string, unknown>, key: string) => {
    const value = row[key];
    const display = typeof value === 'number' && moneyKeys.includes(key)
      ? formatFinancialCurrency(value, currency, lang)
      : formatReportDimensionLabel(key, String(value ?? ''));
    const closedDay=sourceClosedDay(row);
    if ((key==='Business Date'||key==='اليوم') && isCurrentSavedClose(closedDay)) {
      return <button type="button" data-testid="open-saved-business-day" className="font-semibold text-ui-primary underline-offset-2 hover:underline focus-visible:underline"
        aria-label={lang==='ar'?`عرض الإقفال المحفوظ ${closedDay.day} — ${branchNameById(closedDay.branchId)}`:`View saved close ${closedDay.day} — ${branchNameById(closedDay.branchId)}`}
        onClick={()=>{if(isCurrentSavedClose(closedDay))setClosedDaySource(closedDay);}}>{display}</button>;
    }
    const saleId = sourceSaleId(row);
    const isInvoice = key === 'الفاتورة' || key === 'رقم الفاتورة' || key === 'Invoice';
    if (!saleId || !isInvoice || !can('sales.view')) return display;
    return (
      <button type="button"
        className="font-semibold text-ui-primary underline-offset-2 hover:underline focus-visible:underline"
        onClick={() => openSourceSale(saleId)}
        aria-label={lang === 'ar' ? `عرض مصدر الفاتورة ${display}` : `Open source sale ${display}`}>
        {display}
      </button>
    );
  };

  const handleExportExcel = () => exportExcelOutput();
  const handleExportCSV = () => exportCSVOutput();

  const handlePrint = () => {
    if (loading || reportError || columns.length === 0 || !can('reports.print') || groupOutputUnavailable) return;
    if (productGrouped && groupedOutput && productPivot) {
      const headers = groupedOutput.headers;
      const rows = [...groupedOutput.data, groupedOutput.totalRow].map(row => headers.map((header, index) => index === 0 ? String(row[header] ?? '')
        : productPivot.measure === REPORT_ROW_COUNT ? Number(row[header]).toLocaleString('en-US') : formatFinancialCurrency(Number(row[header]), reportType==='inventory'&&inventoryPivotCurrency?inventoryPivotCurrency:currency, lang)));
      openPrintWindow({ title: productGroupedTitle, subtitle: `${productGroupedSubtitle} — ${productGroupedSource}`, headers, rows, lang: lang as 'ar' | 'en' });
      return;
    }
    const reportLabel = reportTypes.find((row) => row.key === reportType)?.label ?? reportType;
    const headers = columns;
    const rows = presentedRows.map((row) => headers.map((header) => {
      const value = row[header];
      if (typeof value === 'number' && moneyKeys.includes(header)) return formatFinancialCurrency(value, currency, lang);
      return String(value ?? '');
    }));
    openPrintWindow({ title: reportLabel, subtitle: reportType === 'inventory' ? `${inventorySubtitle} — ${inventorySource}` : `${reportBranchLabel} — ${appliedReport.current.from} - ${appliedReport.current.to}`, headers, rows, footer: standalone && !showAnalysis && listFooterRow ? headers.map(key => listTotals.has(key) ? String(formatReportTotal(listTotals.get(key)!,key)) : String(listFooterRow[key] ?? '')) : undefined, lang: lang as 'ar' | 'en' });
  };

  latestReportActions.current = {
    exportExcel: handleExportExcel,
    print: handlePrint,
    save: handleSaveCustomReport,
  };
  const canExportHeader = !loading && !reportError && !groupOutputUnavailable && can('reports.export');
  const canPrintHeader = !loading && !reportError && !groupOutputUnavailable && can('reports.print');
  useEffect(() => {
    if (!onActionsReady) return;
    const canExport = canExportHeader;
    const canPrint = canPrintHeader;
    const canSave = !loading && !reportError;
    const controls: ReportsPageActions = {
      canExport, canPrint, canSave,
      exportExcel: () => { if (canExport) latestReportActions.current.exportExcel(); },
      print: () => { if (canPrint) latestReportActions.current.print(); },
      save: () => { if (canSave) latestReportActions.current.save(); },
    };
    onActionsReady(controls);
    return () => onActionsReady(null);
  }, [onActionsReady, loading, reportError, canExportHeader, canPrintHeader]);

  const renderLegacyReportTable = () => (
              <table className="w-full min-w-max text-sm" data-testid="report-results-table">
                <thead className="sticky top-0 z-10 bg-ui-page-alt">
                  <tr className="border-b border-ui-border">
                    {columns.map((key, columnIndex) => (
                      <th key={key} scope="col" aria-sort={tableSort === key ? (tableSortDirection === 'asc' ? 'ascending' : 'descending') : 'none'}
                        className={`px-3 py-2 text-start text-xs font-bold text-ui-muted ${columnIndex === 0 ? 'sticky start-0 z-10 min-w-[190px] bg-ui-page-alt' : 'whitespace-nowrap'}`}>
                        <button type="button" onClick={() => changeSort(key)}
                          className="inline-flex items-center gap-1 hover:text-ui-primary"
                          aria-label={lang === 'ar' ? `ترتيب حسب ${key}` : `Sort by ${key}`}>
                          {key}<span aria-hidden="true">{tableSort === key ? (tableSortDirection === 'asc' ? ' ▲' : ' ▼') : ' ⇅'}</span>
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {pagedRows.rows.map((row, index) => (
                    <tr key={index} className="border-b border-ui-border/60 hover:bg-ui-page-alt">
                      {columns.map((key, columnIndex) => {

                        return (
                          <td key={columnIndex} data-primary={columnIndex === 0} className={`px-3 py-2.5 text-ui-text ${columnIndex === 0 ? 'sticky start-0 bg-ui-surface font-semibold' : 'tabular-nums'}`}>
                            {renderReportCell(row, key)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                {listTotals.size > 0 && (
                  <tfoot className="sticky bottom-0 z-[5] border-t-2 border-ui-border-strong bg-ui-page-alt text-ui-text shadow-[0_-2px_8px_rgba(0,0,0,0.06)]">
                    <tr>
                      {columns.map((key, index) => (
                        <td key={key} className={`whitespace-nowrap px-3 py-2.5 text-sm font-extrabold tabular-nums ${index === 0 ? 'sticky start-0 bg-ui-page-alt' : ''}`}>
                          {listTotals.has(key) ? formatReportTotal(listTotals.get(key)!, key) : key === footerLabelKey ? reportTotalLabel : null}
                        </td>
                      ))}
                    </tr>
                  </tfoot>
                )}
              </table>
  );

  const filterPanel = (
    <div data-testid="detail-filters-popup" className="space-y-2">
      {filterOptionsStatus === 'loading' && <p role="status" className="text-sm text-ui-muted">
        {lang === 'ar' ? 'جارٍ تحميل خيارات الفلاتر…' : 'Loading filter options…'}
      </p>}
      {filterOptionsStatus === 'error' && <p role="alert" className="text-sm text-ui-danger">
        {lang === 'ar' ? 'تعذر تحميل خيارات الفلاتر. تحقق من الاتصال ثم أعد فتح الفلاتر.' : 'Filter options could not be loaded. Check your connection and reopen Filters.'}
      </p>}
      {!lockDateRange && <CustomReportBar
        savedReports={savedReports}
        currentReportType={reportType}
        currentVisibleColumns={visibleColumns}
        currentFilters={filters}
        onSelect={handleRestoreCustomReport}
        onSave={handleSaveCustomReport}
        onDelete={deleteReport}
        lang={lang}
      />}

      {reportType === 'sales_by_product' && <label className="flex items-center gap-2">
        <input type="checkbox" checked={filters.recorded_modifier_combinations === true} onChange={event => {
          setFilters(prev => ({ ...prev, recorded_modifier_combinations: event.target.checked }));
          setFiltersDirty(true);
        }} />
        {lang === 'ar' ? 'تجميع حسب الإضافات المسجلة' : 'Group by recorded modifiers'}
      </label>}
      <ReportFilterBar
        reportType={reportType}
        filters={filters}
        onFilterChange={(dim, value) => {
          setFilters((prev) => ({ ...prev, [dim]: value }));
          setFiltersDirty(true);
        }}
        showDate={showDate}
        period={period}
        onPeriodChange={(key) => applyPeriod(key as PeriodKey)}
        from={from}
        to={to}
        onFromChange={(value) => { setFrom(value); setPeriod('custom'); setFiltersDirty(true); }}
        onToChange={(value) => { setTo(value); setPeriod('custom'); setFiltersDirty(true); }}
        showBranchFilter={false}
        branches={branches}
        branchFilterValue={branchFilter || ''}
        onBranchFilterChange={() => undefined}
        filterOptions={filterOptions}
        filterLabel={filterLabel}
        allLabel={allLabel}
        filterDimensions={REPORT_FILTER_DIMS[reportType]}
        total={reportError && !canShowAvailableSubtotal ? null : summary.total}
        count={summary.count}
        currency={currency}
        lang={lang}
        totalLabel={reportError && data.length > 0 ? (lang === 'ar' ? 'إجمالي السجلات المتاحة' : 'Subtotal of available records') : summaryPresentation.totalLabel}
        countLabel={reportError && data.length > 0 ? (lang === 'ar' ? 'السجلات المتاحة' : 'Available records') : summaryPresentation.countLabel}
        totalIsQuantity={summaryPresentation.totalIsQuantity}
        summaryNote={summaryPresentation.note}
        financialTypes={canFinancial ? financialTypes : []}
        canFinancial={canFinancial}
        onFinancialSelect={(key) => navigate(`/financial-reports?view=${key}&from=${from}&to=${to}`)}
        reportTypes={standalone ? reportTypes.filter((item) => item.key === reportType) : reportTypes}
        onReportTypeChange={standalone ? undefined : handleReportTypeSelect}
        onRunReport={runReport}
        loading={loading}
        pendingChanges={filtersDirty}
        compactDialog={standalone}
        onCancel={closeDetailFilters}
      />
    </div>
  );

  const viewControls = (<div className="inline-flex shrink-0 flex-nowrap items-center gap-1 rounded-lg border border-ui-border bg-ui-page-alt p-1" role="group" aria-label={lang === 'ar' ? 'طريقة عرض التقرير' : 'Report view'}>
            {([{key:'list',icon:List,ar:'قائمة',en:'List'},{key:'pivot',icon:Table2,ar:'محوري',en:'Pivot'}] as const).map(view =>
              <button key={view.key} type="button" data-testid={`report-view-${view.key}`} aria-label={lang === 'ar' ? view.ar : view.en} title={lang === 'ar' ? view.ar : view.en} aria-pressed={(showAnalysis ? analysisView : 'list') === view.key}
                disabled={view.key !== 'list' && !canAnalyze}
                onClick={() => setAnalysisView(view.key)}
                className="flex min-h-9 items-center gap-1 rounded-md px-2 text-xs font-semibold text-ui-muted hover:text-ui-text aria-pressed:bg-ui-surface aria-pressed:text-ui-primary disabled:cursor-not-allowed disabled:opacity-40">
                <view.icon className="h-4 w-4" aria-hidden="true" /><span className={standalone ? 'sr-only' : ''}>{lang === 'ar' ? view.ar : view.en}</span>
              </button>
            )}
          </div>);
  const groupControl = <label className="report-toolbar-control min-w-0 border border-ui-border bg-ui-surface text-ui-text">
    <Table2 size={15} aria-hidden="true" /><span className="shrink-0 text-ui-muted">{lang === 'ar' ? 'تجميع حسب' : 'Group by'}</span>
    <select data-testid="report-group-by" aria-label={lang === 'ar' ? 'تجميع نتائج التقرير' : 'Group report rows'} value={showAnalysis ? groupBy : ''}
      disabled={!canAnalyze} onChange={event => { setGroupBy(event.target.value); setAnalysisView(event.target.value ? 'pivot' : 'list'); }}
      className="min-w-0 max-w-[140px] bg-ui-surface text-xs font-semibold text-ui-text disabled:opacity-50">
      <option value="">{lang === 'ar' ? 'بدون' : 'None'}</option>
      {groupDimensions.map(dimension => <option key={dimension} value={dimension}>{dimension}</option>)}
    </select>
  </label>;
  const tableControls = <><label className={standalone ? 'w-[150px] shrink-0 min-w-0' : 'flex min-w-0 flex-1 flex-col gap-1 text-xs font-semibold text-ui-muted sm:max-w-md'}>
            <span className={standalone ? 'sr-only' : ''}>{lang === 'ar' ? 'بحث داخل نتائج التقرير' : 'Search report results'}</span>
            <input type="search" value={tableSearch}
              onChange={(event) => { setTableSearch(event.target.value); setTablePage(1); }}
              placeholder={standalone ? (lang === 'ar' ? 'بحث النتائج' : 'Search results') : (lang === 'ar' ? 'ابحث عن فاتورة أو صنف أو مبلغ...' : 'Search invoice, item or amount...')}
              className="h-10 w-full min-w-0 rounded-lg border border-ui-border bg-ui-page-alt px-3 text-sm text-ui-text focus-visible:ring-2 focus-visible:ring-ui-ring"
              data-testid="report-table-search" />
          </label>
          <label className={`${showAnalysis ? 'hidden' : 'flex'} shrink-0 flex-col gap-1 text-xs font-semibold text-ui-muted`}>
            <span className={standalone ? 'sr-only' : ''}>{lang === 'ar' ? 'صفوف الصفحة' : 'Rows per page'}</span>
            <select value={tablePageSize}
              onChange={(event) => { setTablePageSize(Number(event.target.value)); setTablePage(1); }}
              className="h-10 rounded-lg border border-ui-border bg-ui-page-alt px-2 text-sm text-ui-text"
              data-testid="report-table-page-size">
              {[10, 25, 50, 100].map((size) => <option key={size} value={size}>{size}</option>)}
            </select>
          </label></>;

  const excelButton = (
      <button type="button" disabled={loading || reportError || columns.length === 0 || groupOutputUnavailable} onClick={handleExportExcel}
        data-testid="report-quick-export-excel"
        title={t('exportExcel')}
        className="report-toolbar-control justify-start rounded-md bg-ui-primary px-3.5 text-ui-primary-fg disabled:cursor-not-allowed disabled:opacity-50">
        <Download className="h-3.5 w-3.5" aria-hidden="true" />
        <span>{productGrouped ? (lang === 'ar' ? 'تصدير التجميع Excel' : 'Grouped Excel export') : (lang === 'ar' ? 'تصدير Excel' : 'Excel export')}</span>
      </button>
  );
  const filterButton=<button type="button" data-testid="toggle-detail-filters"
      aria-haspopup="dialog" aria-expanded={detailFiltersOpen} onClick={openDetailFilters}
      className="report-toolbar-control border border-ui-border bg-ui-surface text-ui-text">
      {standalone?<Filter className="h-4 w-4" aria-hidden="true"/>:<SlidersHorizontal className="h-3.5 w-3.5 text-ui-primary" aria-hidden="true" />}
      <span>{lang === 'ar' ? 'الفلاتر' : 'Filters'}</span>
    </button>;
  const columnButton=<button ref={columnAnchor} type="button" data-testid="report-output-actions" aria-haspopup="dialog" aria-expanded={reportToolsOpen}
      aria-label={lang==='ar'?'الأعمدة':'Columns'}
      onClick={() => setReportToolsOpen(true)}
      className={standalone?'report-column-plus bg-ui-primary text-ui-primary-fg':'report-toolbar-control border border-ui-border bg-ui-surface text-ui-text'}>
      {standalone?<Plus size={18} aria-hidden="true"/>:<Columns3 size={15} aria-hidden="true"/>}
      <span className={standalone?'sr-only':''}>{lang === 'ar' ? 'الأعمدة' : 'Columns'}</span>
    </button>;
  const printButton=can('reports.print') && (
      <button type="button" disabled={loading || reportError || columns.length === 0 || groupOutputUnavailable} onClick={handlePrint}
        data-testid="report-quick-print"
        title={t('print')}
        className="report-toolbar-control border border-ui-border bg-ui-surface text-ui-text disabled:cursor-not-allowed disabled:opacity-50">
        <Printer className="h-4 w-4" aria-hidden="true" />
        <span>{lang === 'ar' ? 'طباعة' : 'Print'}</span>
      </button>);
  const headerActions = <>
    {can('reports.export') && (standalone ? (
      <button ref={exportAnchor} type="button" data-testid="report-export-menu" aria-haspopup="dialog" aria-expanded={exportMenuOpen}
        onClick={() => setExportMenuOpen(value=>!value)} disabled={loading || reportError || columns.length === 0}
        className="report-toolbar-control border border-ui-border bg-ui-surface text-ui-text disabled:opacity-50">
        <Download size={15} aria-hidden="true" />{lang === 'ar' ? 'تصدير' : 'Export'}<ChevronDown size={13} aria-hidden="true"/>
      </button>
    ) : excelButton)}
    {standalone && groupControl}
    {showDate && standalone && <ReportDateRangeControl isAr={lang === 'ar'} range={{ from: appliedReport.current.from, to: appliedReport.current.to }}
      disabled={loading} onApply={range => { setFrom(range.from); setTo(range.to); setPeriod('custom'); runReport(); }} />}
    {!standalone && <>{filterButton}{columnButton}{printButton}</>}
    {showDate && !standalone && (
      <span dir="ltr" data-testid="report-active-period" className="hidden shrink-0 whitespace-nowrap text-xs text-ui-muted xl:inline">
        {filtersBeforeEditing.current?.from ?? from} — {filtersBeforeEditing.current?.to ?? to}
      </span>
    )}
  </>;

  return (
    <div>
      {standalone ? <WorkspaceControls>{headerActions}</WorkspaceControls> : (
        <PageHeader title={reportTypes.find(item => item.key === reportType)?.label ?? t('reports')} actions={headerActions} />
      )}
      {standalone && can('reports.export') && <ReportAnchoredPopover open={exportMenuOpen} anchor={exportAnchor} onClose={() => setExportMenuOpen(false)} title={lang === 'ar' ? 'تصدير التقرير' : 'Export report'} rtl={lang==='ar'} width={250}>
        <div data-testid="report-export-options" className="report-export-options grid gap-1" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
          <Button variant="outline" size="sm" className="w-full justify-start" disabled={loading || reportError || columns.length === 0 || groupOutputUnavailable} onClick={handleExportCSV}><FileDown className="w-4 h-4" /> {productGrouped ? (lang === 'ar' ? 'تصدير التجميع CSV' : 'Grouped CSV export') : t('exportCsv')}</Button>
          {excelButton}
          {productGrouped ? <>
            <Button data-testid="report-detail-export-excel" variant="outline" size="sm" className="w-full justify-start" onClick={() => exportExcelOutput(true)} disabled={loading || reportError || columns.length === 0}><Download className="w-4 h-4" /> {lang === 'ar' ? 'تصدير السجلات الأصلية Excel' : 'Original rows Excel export'}</Button>
            <Button data-testid="report-detail-export-csv" variant="outline" size="sm" className="w-full justify-start" onClick={() => exportCSVOutput(true)} disabled={loading || reportError || columns.length === 0}><FileDown className="w-4 h-4" /> {lang === 'ar' ? 'تصدير السجلات الأصلية CSV' : 'Original rows CSV export'}</Button>
            <p className="text-xs text-ui-muted">{lang === 'ar' ? 'التجميع يطابق الجدول الظاهر. السجلات الأصلية مطابقة للبحث قبل التجميع.' : 'Grouped export matches the visible table. Original rows match the search before grouping.'}</p>
          </> : showAnalysis && <p className="text-xs text-ui-muted">{lang === 'ar' ? 'التصدير يشمل السجلات الأصلية المطابقة للبحث.' : 'Export contains the original matching report rows.'}</p>}
        </div>
      </ReportAnchoredPopover>}
      {standalone ? <ReportAnchoredPopover open={reportToolsOpen} anchor={columnAnchor} onClose={()=>setReportToolsOpen(false)} title={lang==='ar'?'الأعمدة والإخراج':'Columns and output'} rtl={lang==='ar'} width={300}>
        <ColumnPicker inline columns={allColumns} visibleColumns={visibleColumns} onToggle={key=>toggleColumn(key,allColumns)} onShowAll={showAllColumns}
          onMove={(key,direction)=>moveColumn(key,direction,allColumns)} onResetOrder={resetColumnOrder} lang={lang} hiddenCount={hiddenCount}/>
      </ReportAnchoredPopover> : <Modal open={reportToolsOpen} onClose={() => setReportToolsOpen(false)}
        title={lang === 'ar' ? 'الأعمدة والإخراج' : 'Columns and output'} manageFocus>
        <div className="space-y-3" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
          <ColumnPicker inline
            columns={allColumns}
            visibleColumns={visibleColumns}
            onToggle={(key) => toggleColumn(key, allColumns)}
            onShowAll={showAllColumns}
            onMove={(key, direction) => moveColumn(key, direction, allColumns)}
            onResetOrder={resetColumnOrder}
            lang={lang}
            hiddenCount={hiddenCount}
          />
          {!standalone && (can('reports.export') || can('reports.print')) && (
            <div className="grid gap-1">
              {can('reports.export') && <Button variant="ghost" size="sm" className="w-full justify-start" disabled={loading || reportError || columns.length === 0} onClick={handleExportExcel}><Download className="w-4 h-4" /> {t('exportExcel')}</Button>}
              {can('reports.export') && <Button variant="ghost" size="sm" className="w-full justify-start" disabled={loading || reportError || columns.length === 0} onClick={handleExportCSV}><FileDown className="w-4 h-4" /> {t('exportCsv')}</Button>}
              {can('reports.print') && <Button variant="ghost" size="sm" className="w-full justify-start" disabled={loading || reportError || columns.length === 0} onClick={handlePrint}><Printer className="w-4 h-4" /> {t('print')}</Button>}
            </div>
          )}
        </div>
      </Modal>}

      {data.length > 0 && columns.length === 0 && (
        <p role="status" className="mb-3 rounded-xl border border-ui-warning/30 bg-ui-warning-soft px-3 py-2 text-sm text-ui-warning">
          {lang === 'ar'
            ? 'لا توجد أعمدة ظاهرة. اختر عمودًا واحدًا على الأقل من قائمة الأعمدة لعرض النتائج أو تصديرها.'
            : 'No columns are visible. Select at least one column to display or export results.'}
        </p>
      )}

      {reportType === 'sales_by_product' && appliedReport.current.filters.recorded_modifier_combinations && <p role="note" className="mb-3 text-sm text-ui-muted">
        {modifierSourceNote} {lang === 'ar' ? 'لعرض نتيجة تتجاوز ٥٠٠٠ بند، ضيّق الفترة أو استخدم مرشحًا إضافيًا.' : 'Over 5,000 lines: narrow the period or add a filter.'}
      </p>}
      {reportType === 'inventory' && <p role="note" data-testid="inventory-current-source" className="mb-3 text-sm text-ui-muted">{inventorySource}</p>}
      {reportType === 'sales_by_product' && !appliedReport.current.filters.recorded_modifier_combinations && <p role="note" data-testid="product-sales-source-note" className="mb-3 text-sm text-ui-muted">{productGroupedSource}</p>}
      {!history.unlimited && (
        <div className="mb-3 rounded-xl border border-ui-warning/30 bg-ui-warning-soft px-4 py-3 text-sm text-ui-warning">
          {lang === 'ar'
            ? 'نطاق العرض محدود حسب الصلاحية: آخر 7 أيام تظهر كاملة، وما قبلها يخضع لسياسة العرض التاريخي. الإجماليات والتصدير تشمل فقط البيانات المسموح لك برؤيتها.'
            : 'Visibility is permission-limited: the last 7 days are complete, while older history follows the historical visibility policy. Totals and exports include only data you are allowed to see.'}
        </div>
      )}

      {reportError && !loading && (
        <div role="alert" data-testid="reports-incomplete-error" className="mb-3 rounded-xl border border-ui-danger/30 bg-ui-danger-soft px-4 py-3 text-sm text-ui-danger">
          <div className="space-y-2">
            <p className="font-bold">{describeReportFailure(reportFailure, lang === 'ar' ? 'ar' : 'en').title}</p>
            <p className="text-xs leading-relaxed">{describeReportFailure(reportFailure, lang === 'ar' ? 'ar' : 'en').action}</p>
            {reportFailure?.branchId && <p className="text-xs">
              {lang === 'ar' ? 'الفرع الذي تعذّر تحميل بياناته: ' : 'Branch whose data could not be loaded: '}
              <strong>{branchNameById(reportFailure.branchId)}</strong>
            </p>}
            <p className="text-xs">{lang === 'ar' ? 'السجلات المتاحة تظل ظاهرة. أي مجموع معروض يخص هذه السجلات فقط، وليس إجمالي الفترة لكل الفروع.' : 'Available records remain visible. Any subtotal covers those records only and is not the full-period total for all branches.'}</p>
            <button type="button" onClick={() => setQueryVersion((v) => v + 1)}
              data-testid="retry-failed-report"
              className="rounded-lg border border-current px-3 py-1.5 text-xs font-bold">
              {lang === 'ar' ? 'إعادة تحميل التقرير' : 'Retry report'}
            </button>
          </div>
        </div>
      )}

      {activeSavedClose && <Modal manageFocus open onClose={()=>setClosedDaySource(null)}
        title={lang==='ar'?'تفاصيل اليوم المحفوظة':'Saved day details'} size="xl">
        <SavedBusinessDayEvidence key={`${activeSavedClose.scope}:${activeSavedClose.request}:${activeSavedClose.branchId}:${activeSavedClose.day}`}
          branchId={activeSavedClose.branchId} branchName={branchNameById(activeSavedClose.branchId)} day={activeSavedClose.day}/>
      </Modal>}
      <Modal manageFocus open={detailFiltersOpen} onClose={closeDetailFilters}
        title={lang === 'ar' ? 'فلاتر التقرير' : 'Report filters'} size={standalone?'sm':'xl'} centered={standalone}>
        {filterPanel}
      </Modal>

      {standalone && printButton && <div className="report-print-row" data-testid="report-print-row">{printButton}</div>}
      <Card className={standalone?"report-plain-table-card p-3 border-ui-border bg-ui-surface shadow-ui":"p-3 border-ui-border bg-ui-surface shadow-ui"}>
        <div className="mb-2 flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-ui-border pb-2" data-testid="report-view-toolbar">
          <div className="min-w-0">
            {!standalone && <h2 className="text-sm font-bold text-ui-text">{reportTypes.find(item => item.key === reportType)?.label ?? t('reports')}</h2>}
            <p className="text-xs text-ui-muted">{reportBranchLabel} · <span dir="ltr">{reportType === 'inventory' ? inventoryAsOf : `${appliedReport.current.from} — ${appliedReport.current.to}`}</span></p>
          </div>
          {!standalone && viewControls}
          {standalone && <div className="report-table-actions" data-testid="report-table-actions">{tableControls}{filterButton}{columnButton}</div>}
        </div>
        {!loading && !reportError && <div data-testid="report-source-summary" className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-ui-border pb-2 text-xs text-ui-muted">
          {reportType === 'inventory' || (reportType === 'sales_by_product' && (productGrouped || reportBranchIds.length !== 1)) ? null : <span>{summaryPresentation.totalLabel}: <strong className="tabular-nums text-ui-text">{summaryPresentation.totalIsQuantity
            ? new Intl.NumberFormat(lang === 'ar' ? 'ar-EG' : 'en-GB', { maximumFractionDigits: 3 }).format(summary.total)
            : formatFinancialCurrency(summary.total, currency, lang)}</strong></span>}
          <span>{reportType === 'inventory' ? (lang==='ar'?'الأرصدة الظاهرة':'Matching balances') : summaryPresentation.countLabel}: <strong className="tabular-nums text-ui-text">{reportType === 'inventory' || productGrouped ? presentedRows.length : summary.count}</strong></span>
          {summaryPresentation.note && <p className="w-full" role="note">{summaryPresentation.note}</p>}
          {reportType === 'raw_material_consumption' && data.length > 0
            && can('reports.view') && can('reports.costing') && reportBranchIds.length === 1 && reportBranchIds[0] === branchFilter && <button
              type="button" data-testid="raw-consumption-net-link"
              className="rounded-lg border border-ui-border px-3 py-2 text-xs font-semibold text-ui-text"
              onClick={() => navigate(`${APP_ROUTES.consumptionReport}?${new URLSearchParams({
                type:'recorded_raw_consumption', from:appliedReport.current.from, to:appliedReport.current.to, autorun:'1',
              })}`)}>
              {lang === 'ar' ? 'عرض صافي استهلاك الخامات المسجل لنفس الفترة' : 'View recorded net raw consumption for this period'}
            </button>}
        </div>}
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-1.5 empty:hidden" data-testid="report-applied-filters">
          {REPORT_FILTER_DIMS[reportType].flatMap(dim => {
            const value = appliedReport.current.filters[dim];
            if (!value) return [];
            return <button type="button" key={dim} onClick={openDetailFilters}
              className="max-w-full truncate rounded-lg border border-ui-border bg-ui-page-alt px-2.5 py-1.5 text-xs font-semibold text-ui-text">
              {filterLabel(dim)}: {filterOptions(dim).find(option => option.value === value)?.label ?? (lang === 'ar' ? 'مفعّل' : 'Applied')}
            </button>;
          })}
        </div>
        <div className="mb-2 flex flex-wrap items-end justify-between gap-2 border-b border-ui-border pb-2" data-testid="report-table-controls">
          {!standalone && tableControls}
          <p className="w-full text-xs text-ui-muted">
            {showAnalysis ? (lang === 'ar' ? `تحليل كل الـ ${presentedRows.length} نتيجة المحمّلة والمصرّح بها، وليس صفحة واحدة.` : `Analyzing all ${presentedRows.length} loaded authorized rows, not a single page.`) : reportError ? (lang === 'ar' ? `عرض ${pagedRows.first}–${pagedRows.last} من ${pagedRows.total} سجل متاح.` : `Showing ${pagedRows.first}–${pagedRows.last} of ${pagedRows.total} available records.`) : lang === 'ar'
              ? `عرض ${pagedRows.first}–${pagedRows.last} من ${pagedRows.total} نتيجة محمّلة ومصرّح بها. الإجمالي المالي بالأعلى من مصدر التقرير ولا يتغير ببحث الجدول.`
              : `Showing ${pagedRows.first}–${pagedRows.last} of ${pagedRows.total} loaded authorized rows. Financial total above comes from the report source and is unaffected by table search.`}
            {tableSearch.trim() && (lang === 'ar'
              ? ' التصدير والطباعة يشملان نتائج البحث فقط، دون إجمالي مالي غير متطابق.'
              : ' Export and print include searched rows only, without an unmatched financial total.')}
          </p>
        </div>
        {showAnalysis ? (
          <ReportAnalysisPanel key={reportType} rows={presentedRows} columns={columns} measures={totalsByColumn}
            isAr={lang === 'ar'} selectedGroupBy={standalone ? groupBy : undefined} onGroupByChange={standalone ? setGroupBy : undefined} formatMoney={value => formatFinancialCurrency(value, reportType==='inventory'&&inventoryPivotCurrency?inventoryPivotCurrency:currency, lang)}
            countMeasures={cashierCountKeys} formatDimensionLabel={formatReportDimensionLabel} prepared={productPivot ?? undefined}
            onColumnChange={productGrouped ? setProductPivotColumn : undefined} onMeasureChange={productGrouped ? setProductPivotMeasure : undefined} />
        ) : loading ? (
          <div className="flex items-center justify-center py-12"><div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600" /></div>
        ) : presentedRows.length === 0 ? (
          <div className="text-center py-12 text-ui-subtle text-sm">{data.length > 0
            ? (lang === 'ar' ? 'لا توجد نتائج مطابقة للبحث' : 'No matching rows')
            : reportError
              ? (lang === 'ar' ? 'فشل تحميل التقرير — راجع رسالة الخطأ بالأعلى.' : 'Report failed — see the error above.')
              : reportType === 'inventory' ? (lang==='ar'?'لا توجد أرصدة مخزون حالية في نطاق الفروع والمستودع المحدد.':'No current inventory balances in the selected branch and warehouse scope.') : (lang === 'ar' ? `لا توجد سجلات فعلية لهذا التقرير في الفترة ${from} إلى ${to} ونطاق الفروع الحالي. جرّب توسيع الفترة أو تغيير الفرع.` : `No records exist for this report from ${from} to ${to} within the current branch scope. Try another period or branch.`)}</div>
        ) : (
          <div ref={reportRowsRef}>
            <div data-testid="reports-mobile-results" data-table-viewport="" tabIndex={0}
              role="region" aria-label={lang === 'ar' ? 'نتائج التقرير، تمرير أفقي' : 'Report results, horizontal scrolling'}
              className="report-readable-viewport overflow-auto overscroll-x-contain overscroll-y-auto">
              {desktopReportPresentation ? (
                <OptionalDesktopTableBoundary fallback={<DeferredDesktopTable render={renderLegacyReportTable} />}>
                  <Suspense fallback={<DeferredDesktopTable render={renderLegacyReportTable} />}>
                    <PremierReportAntTable rows={pagedRows.rows} columns={columns}
                      paginationKey={pagedRows.page} isRtl={lang === 'ar'}
                      sort={tableSort} direction={tableSortDirection} changeSort={changeSort}
                      renderCell={renderReportCell} totals={listTotals} totalLabel={reportTotalLabel}
                      formatTotal={formatReportTotal} />
                  </Suspense>
                </OptionalDesktopTableBoundary>
              ) : renderLegacyReportTable()}
            </div>
            {listTotals.size > 0 && <p className="mt-2 text-xs text-ui-muted" data-testid="report-column-total-scope">{lang === 'ar' ? 'الإجماليات تشمل كل النتائج المطابقة للبحث، وليس الصفحة الحالية. لا تجمع الأسعار أو النسب أو وحدات القياس المختلفة.' : 'Totals cover all matching rows, not just this page. Rates, unit prices and incompatible units are not summed.'}</p>}
            {pagedRows.totalPages > 1 && (
              <nav className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-ui-border pt-3 text-xs text-ui-muted" aria-label={lang === 'ar' ? 'صفحات نتائج التقرير' : 'Report result pages'} data-testid="report-table-pagination">
                <span>{lang === 'ar' ? `الصفحة ${pagedRows.page} من ${pagedRows.totalPages}` : `Page ${pagedRows.page} of ${pagedRows.totalPages}`}</span>
                <div className="flex items-center gap-2">
                  <button type="button" disabled={pagedRows.page <= 1} onClick={() => setTablePage(pagedRows.page - 1)}
                    className="rounded-lg border border-ui-border px-3 py-2 text-ui-text disabled:cursor-not-allowed disabled:opacity-40">
                    {lang === 'ar' ? 'السابق' : 'Previous'}
                  </button>
                  <button type="button" disabled={pagedRows.page >= pagedRows.totalPages} onClick={() => setTablePage(pagedRows.page + 1)}
                    className="rounded-lg border border-ui-border px-3 py-2 text-ui-text disabled:cursor-not-allowed disabled:opacity-40">
                    {lang === 'ar' ? 'التالي' : 'Next'}
                  </button>
                </div>
              </nav>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}
