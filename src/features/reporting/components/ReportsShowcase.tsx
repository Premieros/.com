import { Link } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, BarChart3, Layers3, RefreshCw, Store, Trophy, TrendingUp } from 'lucide-react';
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Legend,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { loadDashboardSalesSnapshot, type DashboardSalesSnapshot } from '@/features/dashboard/services/dashboardSnapshot';
import { useSettings } from '@/context/SettingsContext';
import { useBranchScope } from '@/lib/branchScope';
import { useCan } from '@/lib/permissions';
import { formatFinancialCurrency } from '@/lib/format';
import { canonicalReportCurrency, sharedReportCurrency } from '../reportCurrency';
import { APP_ROUTES } from '@/core/navigation/routes';
import { DashboardBreakdown } from '@/features/dashboard/components/DashboardBreakdown';
import { comparisonPeriod } from '../reportComparison';
import { addIsoDays, reportDateRangeUtc } from '@/lib/businessTime';
import type { ReportType } from '../reportFilters';
import type { IncomeKpiVerified } from './ReportsExecutiveKpis';

type Panel = {
  id: 'payment' | 'orders' | 'time' | 'branches' | 'products';
  report: ReportType;
  ar: string;
  en: string;
  icon: typeof BarChart3;
};
const PANELS: Panel[] = [
  { id: 'payment', report: 'sales_by_payment', ar: 'صافي المدفوعات حسب الطريقة', en: 'Net payments by method', icon: Layers3 },
  { id: 'orders', report: 'detailed_invoices', ar: 'الطلبات حسب النوع', en: 'Orders by type', icon: Layers3 },
  { id: 'time', report: 'sales', ar: 'المبيعات حسب الفترة', en: 'Sales over time', icon: TrendingUp },
  { id: 'branches', report: 'sales', ar: 'المبيعات حسب الفروع', en: 'Sales by branch', icon: Store },
  { id: 'products', report: 'sales_by_product', ar: 'الأصناف الأكثر مبيعًا (بالكمية)', en: 'Top products (units)', icon: Trophy },
];
type Loaded = { snapshot: DashboardSalesSnapshot; scopeKey: string; from: string; to: string };

export function ReportsShowcase({
  isAr, allowedReportTypes, from, to, hasAuthorizedBranches, verifiedIncome, canViewIncome = false,
}: {
  isAr: boolean;
  allowedReportTypes: ReadonlySet<ReportType>;
  from: string;
  to: string;
  hasAuthorizedBranches: boolean;
  verifiedIncome: IncomeKpiVerified | null;
  canViewIncome?: boolean;
}) {
  const branchScope = useBranchScope();
  const can = useCan();
  const { effectiveSettings } = useSettings();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [focusedPanel, setFocusedPanel] = useState<Panel['id'] | null>(null);
  const [compare, setCompare] = useState(false);
  const generation = useRef(0);
  // The invoker-security snapshot reads sales under the same permission as invoices.
  const canReadSnapshot = can('sales.view') && (can('dashboard.view') || can('reports.view'));
  const panels = PANELS.filter((panel) => allowedReportTypes.has(panel.report));
  const activePanel = panels.find((panel) => panel.id === focusedPanel);
  const displayedPanels = activePanel ? [activePanel] : panels;
  const showComparison = compare && can('history.unlimited');
  const branchIds = branchScope.selectedBranchIds;
  const currencyCodes = branchIds.map((id) => effectiveSettings(id)?.currency);
  const commonCurrency = sharedReportCurrency(currencyCodes);
  const current = loaded?.scopeKey === branchScope.scopeKey && loaded.from === from && loaded.to === to
    && canReadSnapshot ? loaded.snapshot : null;
  const money = (value: number) => commonCurrency
    ? formatFinancialCurrency(value, commonCurrency, isAr ? 'ar' : 'en')
    : value.toLocaleString(isAr ? 'ar-EG' : 'en-US');

  useEffect(() => {
    generation.current += 1;
    setLoaded(null);
    setError(null);
    setLoading(false);
    return () => { generation.current += 1; };
  }, [branchScope.scopeKey, from, to, canReadSnapshot]);

  const load = async () => {
    // A scope change must start a fresh request even while an older request is loading.
    if (!canReadSnapshot || !hasAuthorizedBranches) return;
    const version = ++generation.current;
    setLoading(true);
    setLoaded(null);
    setError(null);
    try {
      const { startIso, endExclusiveIso } = reportDateRangeUtc(from, to);
      const prior = comparisonPeriod({ from, to }, 'previous');
      const previous = reportDateRangeUtc(prior.from, prior.to);
      const currentToInclusive = new Date(Date.parse(endExclusiveIso) - 1).toISOString();
      const previousTo = new Date(Date.parse(previous.endExclusiveIso) - 1).toISOString();
      const snapshot = await loadDashboardSalesSnapshot({
        branchId: branchIds.length === 1 ? branchIds[0] : null,
        branchIds: [...branchIds],
        currentFrom: startIso,
        currentTo: currentToInclusive,
        previousFrom: previous.startIso,
        previousTo,
        granularity: 'day',
        timezone: 'Africa/Cairo',
      });
      if (version === generation.current) {
        if (!snapshot) throw new Error('SNAPSHOT_UNAVAILABLE');
        setLoaded({ snapshot, scopeKey: branchScope.scopeKey, from, to });
      }
    } catch {
      if (version === generation.current) setError(isAr
        ? 'لم نتمكن من عرض مبيعات الفترة المختارة. اضغط «تحديث الرسوم»؛ وإذا تكرر الأمر جرّب فترة أقصر أو فرعًا واحدًا ثم أبلغ مسؤول النظام.'
        : 'We could not display sales for this period. Refresh the charts; if this continues, try a shorter period or one branch and contact your administrator.');
    } finally {
      if (version === generation.current) setLoading(false);
    }
  };

  // Query the existing snapshot as soon as authorized scope/period changes.
  // A failed request remains visible, never silently replaced with zeros.
  useEffect(() => {
    if (canReadSnapshot && hasAuthorizedBranches && panels.length > 0) void load();
    // One request per authorized scope/range; manual refresh is also available.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [branchScope.scopeKey, from, to, canReadSnapshot, hasAuthorizedBranches]);

  if (!panels.length) return null;

  const channelNames: Record<string, { ar: string; en: string }> = {
    dine_in: { ar: 'داخل المطعم', en: 'Dine in' },
    delivery: { ar: 'طلبات خارجية (توصيل)', en: 'Delivery' },
    takeaway: { ar: 'طلبات استلام', en: 'Takeaway' },
    drive_thru: { ar: 'طلبات السيارات', en: 'Drive through' },
    online: { ar: 'الطلبات الإلكترونية', en: 'Online' },
  };
  const detailRoute = (type: ReportType) => `${APP_ROUTES.reportView}?${new URLSearchParams({ type, from, to })}`;
  const orderDetailRoute = detailRoute('detailed_invoices');
  const incomeDetail = canViewIncome ? `${APP_ROUTES.reportView}?${new URLSearchParams({ section: 'financial', view: 'income', from, to })}` : undefined;
  const detailForSummary = (id: string) => {
    if (id === 'cogs' || id === 'margin' || id === 'net') return incomeDetail;
    const type: ReportType = id === 'orders' ? 'detailed_invoices' : 'sales';
    return allowedReportTypes.has(type) ? detailRoute(type) : undefined;
  };
  const orderTypes = (current?.orderTypes || []).map(({ key, count }) => ({
    key,
    label: (channelNames[key] || { ar: key, en: key })[isAr ? 'ar' : 'en'],
    value: count,
    href: key === 'other' || key === 'unlisted' ? undefined : `${orderDetailRoute}&order_type=${encodeURIComponent(key)}`,
  }));
  const paymentTotals = new Map<string, number>();
  for (const { method, total } of current?.paymentMethods ?? []) {
    paymentTotals.set(method, (paymentTotals.get(method) ?? 0) + total);
  }
  const paymentLabels: Record<string, readonly [string, string]> = {
    cash: ['نقدي', 'Cash'], card: ['بطاقة', 'Card'], visa: ['فيزا / ماستركارد', 'Visa / Mastercard'],
    bank: ['تحويل بنكي', 'Bank transfer'], transfer: ['تحويل', 'Transfer'], instapay: ['إنستاباي', 'InstaPay'],
    wallet: ['محفظة إلكترونية', 'Wallet'], split: ['مختلط غير موزع', 'Unallocated split'],
    credit: ['آجل', 'Credit'], other: ['أخرى', 'Other'],
  };
  const payments = [...paymentTotals].sort((a, b) => b[1] - a[1]).map(([key, value]) => ({
    key, value, label: paymentLabels[key]?.[isAr ? 0 : 1] ?? key,
  }));
  const series = new Map<string, { name: string; value: number; previous: number }>();
  for (const item of current?.currentSeries ?? []) {
    const name = item.bucket.slice(0, 10);
    series.set(name, { name, value: item.sales, previous: 0 });
  }
  if (showComparison && current) {
    const prior = comparisonPeriod({ from, to }, 'previous');
    const days = Math.round((Date.parse(from) - Date.parse(prior.from)) / 86400000);
    for (const item of current.previousSeries) {
      const name = addIsoDays(item.bucket.slice(0, 10), days);
      const row = series.get(name) ?? { name, value: 0, previous: 0 };
      series.set(name, { ...row, previous: item.sales });
    }
  }
  const branches = (current?.branches || []).map((item) => {
    const branch = branchScope.organizationBranches.find((entry) => entry.id === item.branchId);
    return {
      name: (isAr ? branch?.name : (branch?.name_en || branch?.name)) || item.branchId.slice(0, 8),
      value: item.sales,
    };
  });
  const topProducts = current?.topProducts || [];

  const chart = (id: Panel['id']) => {
    if (id === 'products') {
      return topProducts.length ? (
        <div className="space-y-2 p-2" data-testid="reports-top-products-data">
          {topProducts.slice(0, 5).map((product, index) => (
            <div key={`${product.name}-${index}`} className="flex items-center gap-3 text-xs">
              <span className="w-5 text-ui-muted">{index + 1}</span>
              <span className="min-w-0 flex-1 truncate font-semibold text-ui-text">{product.name}</span>
              <span className="font-bold tabular-nums text-ui-primary">{product.quantity.toLocaleString(isAr ? 'ar-EG' : 'en-US')}</span>
            </div>
          ))}
        </div>
      ) : <p className="py-12 text-center text-xs text-ui-muted">{isAr ? 'لم تُسجّل مبيعات أصناف في هذه الفترة. جرّب توسيع الفترة أو اختيار فرع آخر.' : 'No product sales were recorded in this period. Try a longer period or another branch.'}</p>;
    }
    if (id === 'orders') {
      return orderTypes.length ? <div className="p-2"><DashboardBreakdown rows={orderTypes}
        formatValue={(value) => value.toLocaleString(isAr ? 'ar-EG' : 'en-US')} /></div>
        : <p className="py-12 text-center text-xs text-ui-muted">{isAr ? 'لا توجد طلبات في هذه الفترة' : 'No orders in this period'}</p>;
    }
    if (!commonCurrency) return (
      <p className="py-12 text-center text-xs text-ui-muted">
        {isAr ? 'الفروع المختارة لا تستخدم عملة واحدة معروفة.' : 'The selected branches do not have one known currency.'}
      </p>
    );
    if (id === 'payment') {
      return payments.length ? <div className="p-2"><DashboardBreakdown rows={payments} formatValue={money} /></div>
        : <p className="py-12 text-center text-xs text-ui-muted">{isAr ? 'لا توجد مدفوعات في هذه الفترة' : 'No payments in this period'}</p>;
    }
    const data = id === 'time' ? [...series.values()].sort((a, b) => a.name.localeCompare(b.name)) : branches;
    return data.length ? (
      <div className="h-48 w-full" dir="ltr" data-testid={id === 'time' ? 'reports-daily-sales-chart' : 'reports-branch-sales-chart'}>
        <ResponsiveContainer width="100%" height="100%">
          {id === 'time' ? (
            <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 12 }}>
              <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
              <XAxis dataKey="name" tick={{ fontSize: 9 }} />
              <YAxis tick={{ fontSize: 9 }} width={45} />
              <Tooltip formatter={(value: number) => money(Number(value))} />
              {showComparison && <Legend />}
              <Area type="monotone" dataKey="value" name={isAr ? 'الفترة الحالية' : 'Current period'}
                stroke="rgb(var(--ui-primary))" fill="rgb(var(--ui-accent))" fillOpacity={0.18} strokeWidth={2.2} isAnimationActive={false} />
              {showComparison && <Area type="monotone" dataKey="previous" name={isAr ? 'الفترة السابقة' : 'Previous period'}
                stroke="rgb(var(--ui-muted))" strokeDasharray="5 4" fill="none" isAnimationActive={false} />}
            </AreaChart>
          ) : (
            <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 12 }}>
              <CartesianGrid strokeDasharray="3 3" opacity={0.2} />
              <XAxis dataKey="name" tick={{ fontSize: 9 }} />
              <YAxis tick={{ fontSize: 9 }} width={45} />
              <Tooltip formatter={(value: number) => money(Number(value))} />
              <Bar dataKey="value" fill="rgb(var(--ui-primary))" radius={[6, 6, 0, 0]} isAnimationActive={false} />
            </BarChart>
          )}
        </ResponsiveContainer>
      </div>
    ) : <p className="py-12 text-center text-xs text-ui-muted">{isAr ? 'لا توجد عمليات لهذا الرسم ضمن الفترة المختارة. جرّب فترة أخرى أو فرعًا مختلفًا.' : 'No activity for this chart in the selected period. Try another date range or branch.'}</p>;
  };

  const comparableIncome = verifiedIncome && commonCurrency && canonicalReportCurrency(verifiedIncome.currency) === commonCurrency
    ? verifiedIncome.values : null;
  const margin = comparableIncome && comparableIncome.net_revenue > 0
    ? comparableIncome.net_income / comparableIncome.net_revenue * 100 : null;
  const accountingNotice = isAr
    ? 'لم يكتمل حساب بعض مؤشرات الربح والتكلفة. راجع قائمة «مؤشرات قائمة الدخل» أدناه لمعرفة الفرع أو البيان الناقص المطلوب استكماله.'
    : 'Some profit and cost figures are not complete. Check Income statement KPIs below to see the affected branch and missing information.';
  const hasUnmatchedRevenue = !!current && current.current.orders === 0 && !!comparableIncome && comparableIncome.net_revenue !== 0;
  const summaryCards = [
    { id: 'average', ar: 'متوسط قيمة الطلب', en: 'Average order', value: current && commonCurrency ? money(current.current.orders > 0 ? current.current.sales / current.current.orders : 0) : null, tone: 'from-rose-50 to-pink-100/60 dark:from-rose-950/30 dark:to-ui-surface' },
    { id: 'orders', ar: 'عدد الطلبات', en: 'Orders', value: current ? current.current.orders.toLocaleString(isAr ? 'ar-EG' : 'en-US') : null, tone: 'from-blue-50 to-blue-100/70 dark:from-blue-950/30 dark:to-ui-surface' },
    { id: 'sales', ar: 'صافي مبيعات الفواتير', en: 'Net invoiced sales', value: current && commonCurrency ? money(current.current.sales) : null, tone: 'from-emerald-50 to-green-100/70 dark:from-emerald-950/30 dark:to-ui-surface' },
    { id: 'cogs', ar: 'تكلفة المواد (COGS)', en: 'Cost of goods sold', value: comparableIncome ? money(comparableIncome.cogs) : null, tone: 'from-sky-50 to-blue-100/60 dark:from-sky-950/30 dark:to-ui-surface' },
    { id: 'margin', ar: 'معدل الربح الصافي', en: 'Net profit margin', value: margin === null ? null : `${margin.toFixed(1)}%`, tone: 'from-amber-50 to-orange-100/70 dark:from-amber-950/30 dark:to-ui-surface' },
    { id: 'net', ar: 'الربح الصافي', en: 'Net profit', value: comparableIncome ? money(comparableIncome.net_income) : null, tone: 'from-teal-50 to-emerald-100/70 dark:from-teal-950/30 dark:to-ui-surface' },
  ];

  return (
    <section data-testid="reports-visual-overview" className="space-y-4">
      <div className="rounded-[22px] border border-ui-border bg-ui-surface p-4 shadow-ui sm:p-5" data-testid="reports-performance-summary">
        <h2 className="mb-3.5 flex items-center gap-2 text-base font-bold text-ui-text"><BarChart3 className="h-5 w-5 text-ui-primary" />{isAr ? 'ملخص الأداء' : 'Performance summary'}</h2>
        <div className="premier-refresh-stagger grid grid-cols-2 gap-3 sm:grid-cols-3 2xl:grid-cols-6">
          {summaryCards.map((card) => {
            const href = detailForSummary(card.id);
            const content = <>
              <span className="flex items-start justify-between gap-1 text-xs font-semibold text-ui-muted">{isAr ? card.ar : card.en}
                {href && <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ui-primary" />}
              </span>
              <span className="mt-2 block break-words text-lg font-bold tabular-nums text-ui-text">
                {card.value ?? (loading ? (isAr ? 'جارٍ التحميل' : 'Loading') : (isAr ? 'غير متاح' : 'Unavailable'))}
              </span>
            </>;
            const classes = `min-w-0 rounded-[18px] border border-ui-border bg-ui-page-alt p-3.5 transition`;
            return href ? (
              <Link key={card.id} to={href} data-testid={`overview-kpi-${card.id}`}
                className={`${classes} block text-start hover:border-ui-primary/50 focus-visible:ring-2 focus-visible:ring-ui-ring`}>
                {content}
              </Link>
            ) : <div key={card.id} className={classes} data-testid={`overview-kpi-${card.id}`}>{content}</div>;
          })}
        </div>
        {hasUnmatchedRevenue && comparableIncome && (
          <p role="status" data-testid="reports-revenue-without-invoices"
            className="mt-3 rounded-lg border border-ui-warning/30 bg-ui-warning-soft px-3 py-2 text-sm text-ui-text">
            {isAr
              ? `قائمة الدخل تعرض صافي إيرادات ${money(comparableIncome.net_revenue)}، بينما لم تظهر فواتير في سجل البيع للفروع والفترة المحددة. افتح قائمة الدخل لمراجعة القيود أو تحقّق من الفرع والفترة.`
              : `The income statement shows net revenue of ${money(comparableIncome.net_revenue)}, while the sales register returned no invoices for these branches and dates. Open the income statement to review the entries or check the branch and dates.`}
            {incomeDetail && <Link to={incomeDetail} className="ms-2 font-bold text-ui-primary underline">{isAr ? 'قائمة الدخل' : 'Income statement'}</Link>}
          </p>
        )}
        {!comparableIncome && canViewIncome && <p className="mt-2.5 text-xs text-ui-muted">{accountingNotice}</p>}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="inline-flex items-center gap-2 text-base font-bold text-ui-text sm:text-lg">
          <BarChart3 className="h-5 w-5 text-ui-primary" />
          {isAr ? 'التحليلات' : 'Analytics'}
        </h2>
        {error && <button type="button" data-testid="load-overview-charts" onClick={() => void load()}
          className="inline-flex items-center gap-2 rounded-full border border-ui-border bg-ui-surface px-3 py-2 text-xs font-semibold text-ui-text">
          <RefreshCw className="h-4 w-4" aria-hidden="true" />
          {isAr ? 'تحديث الرسوم' : 'Refresh charts'}
        </button>}
        {activePanel && <button type="button" onClick={() => setFocusedPanel(null)}
          className="rounded-full border border-ui-border bg-ui-surface px-3 py-2 text-xs font-semibold text-ui-text">
          {isAr ? 'كل التحليلات' : 'All analyses'}
        </button>}
      </div>
      {current && !commonCurrency && <p role="status" className="rounded-[18px] border border-ui-warning/30 bg-ui-warning-soft px-4 py-2.5 text-xs text-ui-warning">
        {isAr ? 'تعذّر جمع المبالغ: بعض الفروع المختارة لا تستخدم العملة نفسها أو لم تُحدّد عملتها. اختر فرعًا واحدًا أو صحّح عملات الفروع في الإعدادات؛ أعداد الطلبات والكميات متاحة.' : 'Amounts cannot be combined: selected branches use different or missing currencies. Select one branch or correct branch currency settings; counts and quantities remain available.'}
      </p>}
      {!canReadSnapshot && <p className="text-xs text-ui-muted">
        {isAr ? 'لا تملك صلاحية عرض ملخص المبيعات. اطلب من مدير النظام منحك صلاحية عرض المبيعات للفروع المطلوبة.' : 'You do not have permission to view the sales overview. Ask your administrator for sales viewing access for the needed branches.'}
      </p>}
      {error && <p role="alert" className="rounded-[18px] border border-ui-danger/30 bg-ui-danger-soft p-3 text-xs text-ui-danger">{error}</p>}
      {canReadSnapshot && !hasAuthorizedBranches && <p className="text-sm text-ui-muted">
        {isAr ? 'اختر فرعًا من «الفترة والفرع» لعرض بياناته.' : 'Select a branch in Dates and branch to see its data.'}
      </p>}
      {canReadSnapshot && loading && <p role="status" className="text-sm text-ui-muted">
        {isAr ? 'جارٍ تحميل التحليلات…' : 'Loading analytics…'}
      </p>}
      {current && current.current.orders === 0 && <p className="rounded-lg border border-ui-border bg-ui-surface px-4 py-3 text-sm text-ui-muted">
        {isAr ? 'لا توجد فواتير ظاهرة في سجل البيع ضمن هذا النطاق.' : 'No invoices are visible in the sales register for this scope.'}
      </p>}
      {current && current.current.orders > 0 && <div className={`premier-refresh-stagger grid gap-4 ${activePanel ? '' : 'md:grid-cols-2'}`}>
        {displayedPanels.map((panel) => {
          const Icon = panel.icon;
          return (
            <div key={panel.id} data-testid={`report-shortcut-${panel.id}`}
              className="min-w-0 rounded-[22px] border border-ui-border bg-ui-surface p-5 shadow-ui">
              <div className="flex items-center justify-between gap-2">
                <h3 className="inline-flex min-w-0 items-center gap-2 text-sm font-bold text-ui-text">
                  <Icon className="h-5 w-5 shrink-0 text-ui-primary" />
                  <Link to={detailRoute(panel.report)} data-testid={`report-detail-shortcut-${panel.id}`}
                    className="inline-flex items-center gap-1.5 hover:underline">
                    {isAr ? panel.ar : panel.en}
                    <ArrowUpRight aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-ui-primary" />
                  </Link>
                </h3>
                <div className="ms-auto flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {panel.id === 'time' && can('history.unlimited') && (
                  <button type="button" aria-pressed={showComparison} onClick={() => setCompare((value) => !value)}
                    className="ms-auto rounded-full border border-ui-border px-3 py-1.5 text-xs font-semibold aria-pressed:border-ui-primary aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary">
                    {isAr ? 'مقارنة بالفترة السابقة' : 'Compare previous period'}
                  </button>
                )}
                <button type="button" aria-pressed={activePanel?.id === panel.id}
                  aria-label={isAr ? `تركيز الرسم: ${panel.ar}` : `Focus chart: ${panel.en}`}
                  title={isAr ? 'تركيز الرسم' : 'Focus chart'}
                  className="rounded-full border border-ui-border p-1.5 text-ui-muted hover:text-ui-primary aria-pressed:text-ui-primary"
                  onClick={() => setFocusedPanel(activePanel?.id === panel.id ? null : panel.id)}>
                  <Icon aria-hidden="true" className="h-3.5 w-3.5" />
                </button>
                </div>
              </div>
              <div className="mt-4 min-h-44 rounded-[16px] bg-ui-page-alt/60 py-2">
                {chart(panel.id)}
              </div>
            </div>
          );
        })}
      </div>}
    </section>
  );
}
