import { PageHeader } from '@/components/PageHeader';
import { Modal } from '@/components/Modal';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Search, Star, LayoutGrid, SlidersHorizontal, ChevronDown } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ReportsExecutiveKpis, type IncomeKpiVerified } from '../components/ReportsExecutiveKpis';
import { ReportsShowcase } from '../components/ReportsShowcase';
import { useCan, type Permission } from '@/lib/permissions';
import { useBranchScope } from '@/lib/branchScope';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { addIsoDays, businessDateISO } from '@/lib/businessTime';
import { useLanguage } from '@/context/LanguageContext';
import { REPORT_REGISTRY, REPORT_CATEGORIES, type ReportCategory } from '../reportRegistry';
import type { ReportType } from '../reportFilters';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { businessFinancialViewAllowed, businessReportAllowed } from '@/core/organizations/businessRuntime';

type FinancialView =
  | 'trial_balance'
  | 'ledger'
  | 'treasury_statement'
  | 'inventory_movement'
  | 'income'
  | 'balance_sheet'
  | 'ar_aging'
  | 'ap_aging'
  | 'aging_summary'
  | 'cash_flow'
  | 'party_statement';

// Reuse the same registry, permissions and report loaders used by the
// operational screens. No shadow reporting engine or summary SQL is created.
const FAVORITES_KEY = 'premire_report_favorites';

function loadFavorites(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch { return []; }
}

const FINANCIAL_REPORTS: Array<{ key: FinancialView; ar: string; en: string }> = [
  { key: 'treasury_statement', ar: 'كشف حساب بنك / خزنة', en: 'Bank / Treasury Statement' },
  { key: 'inventory_movement', ar: 'حركة صنف', en: 'Item Movement' },
  { key: 'ledger', ar: 'دفتر الأستاذ', en: 'General Ledger' },
  { key: 'trial_balance', ar: 'ميزان المراجعة', en: 'Trial Balance' },
  { key: 'income', ar: 'قائمة الدخل', en: 'Income Statement' },
  { key: 'balance_sheet', ar: 'الميزانية', en: 'Balance Sheet' },
  { key: 'ar_aging', ar: 'أعمار ديون العملاء', en: 'AR Aging' },
  { key: 'ap_aging', ar: 'أعمار ديون الموردين', en: 'AP Aging' },
  { key: 'aging_summary', ar: 'ملخص الذمم', en: 'Aging Summary' },
  { key: 'cash_flow', ar: 'التدفقات النقدية', en: 'Cash Flow' },
  { key: 'party_statement', ar: 'كشف حساب عميل / مورد', en: 'Party Statement' },
];

export function ReportsCenterPage() {
  const can = useCan();
  const branchScope = useBranchScope();
  const history = useHistoryAccess();
  const [draftFrom, setDraftFrom] = useState(() => addIsoDays(businessDateISO(), -6));
  const [draftTo, setDraftTo] = useState(() => businessDateISO());
  const [dateRange, setDateRange] = useState(() => ({ from: addIsoDays(businessDateISO(), -6), to: businessDateISO() }));
  const [periodError, setPeriodError] = useState(false);
  const [overviewRun, setOverviewRun] = useState(0);
  const [verifiedIncome, setVerifiedIncome] = useState<IncomeKpiVerified | null>(null);
  const { lang } = useLanguage();
  const { runtime } = useOrganizationModules();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const hasReportWorkspaceTabs = pathname === '/reports' && can('reports.view');
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<ReportCategory | 'all'>('all');
  const [favorites, setFavorites] = useState<string[]>(loadFavorites);
  const [showDirectory, setShowDirectory] = useState(false);
  const [pendingReport, setPendingReport] = useState<string>('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const toggleFavorite = useCallback((key: string) => {
    setFavorites((previous) => {
      const next = previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key];
      localStorage.setItem(FAVORITES_KEY, JSON.stringify(next));
      return next;
    });
  }, []);


  const permittedOperational = useMemo(
    () => REPORT_REGISTRY.filter((report) =>
      report.permissions.every((permission) => can(permission as Permission))
      && businessReportAllowed(runtime, report.key, report.category)
    ),
    [can, runtime],
  );

  const initialOperational = permittedOperational.find((report) => report.key === 'sales_by_payment')?.key || permittedOperational[0]?.key || '';

  const canFinancial = can('reports.financial');
  const allowedFinancialViews = FINANCIAL_REPORTS.filter((report) => businessFinancialViewAllowed(runtime, report.key));
  const defaultReport = initialOperational || (canFinancial && allowedFinancialViews.length > 0 ? `financial:${allowedFinancialViews[0].key}` : '');
  useEffect(() => { if (!pendingReport && defaultReport) setPendingReport(defaultReport); }, [pendingReport, defaultReport]);

  const filteredOperational = useMemo(() => {
    const q = search.trim().toLowerCase();
    const categoryReports = activeCategory === 'all' ? permittedOperational : permittedOperational.filter((item) => item.category === activeCategory);
    if (!q) return categoryReports;
    return categoryReports.filter((report) =>
      report.title.toLowerCase().includes(q)
      || report.titleEn.toLowerCase().includes(q)
      || report.description.toLowerCase().includes(q)
      || report.descriptionEn.toLowerCase().includes(q)
      || report.key.toLowerCase().includes(q)
    );
  }, [search, activeCategory, permittedOperational]);

  const filteredFinancial = useMemo(() => {
    if (!canFinancial || (activeCategory !== 'all' && activeCategory !== 'financial')) return [];
    const allowed = FINANCIAL_REPORTS.filter((report) => businessFinancialViewAllowed(runtime, report.key));
    const q = search.trim().toLowerCase();
    if (!q) return allowed;
    return allowed.filter((report) =>
      report.ar.toLowerCase().includes(q)
      || report.en.toLowerCase().includes(q)
      || report.key.toLowerCase().includes(q)
    );
  }, [search, activeCategory, canFinancial, runtime]);

  const permittedCategories = useMemo(() => {
    const used = new Set(permittedOperational.map((item) => item.category));
    if (canFinancial && FINANCIAL_REPORTS.some((item) => businessFinancialViewAllowed(runtime, item.key))) {
      used.add('financial');
    }
    return (Object.entries(REPORT_CATEGORIES) as Array<[ReportCategory, typeof REPORT_CATEGORIES[ReportCategory]]>)
      .filter(([key]) => used.has(key))
      .sort((a, b) => a[1].order - b[1].order);
  }, [permittedOperational, canFinancial, runtime]);

  const datesAreAllowed = () => {
    const valid = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
      && !Number.isNaN(Date.parse(`${value}T12:00:00Z`))
      && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
    if (!valid(draftFrom) || !valid(draftTo) || draftFrom > draftTo) {
      setPeriodError(true);
      return false;
    }
    const allowed = history.clampRange(draftFrom, draftTo);
    if (allowed.from !== draftFrom || allowed.to !== draftTo) {
      setPeriodError(true);
      return false;
    }
    return true;
  };

  const applyOverviewDates = () => {
    if (!datesAreAllowed()) return;
    setPeriodError(false);
    setDateRange({ from: draftFrom, to: draftTo });
    setOverviewRun((value) => value + 1);
    const target = pendingReport || defaultReport;
    if (target.startsWith('financial:')) {
      const view = target.slice('financial:'.length);
      if (canFinancial && allowedFinancialViews.some((entry) => entry.key === view)) {
        navigate(`/reports/view?section=financial&view=${view}&from=${draftFrom}&to=${draftTo}`);
      }
    } else if (permittedOperational.some((entry) => entry.key === target)) {
      navigate(`/reports/view?type=${target}&from=${draftFrom}&to=${draftTo}`);
    }
    setShowDirectory(false);
  };

  // Choosing a type only changes the selection; the single View button opens details.
  const selectOperational = useCallback((type: ReportType) => {
    setPendingReport(type);
    setShowDirectory(false);
  }, []);
  const selectFinancial = useCallback((view: FinancialView) => {
    setPendingReport(`financial:${view}`);
    setShowDirectory(false);
  }, []);

  const allowedReportTypes = useMemo(
    () => new Set(permittedOperational.map((report) => report.key)),
    [permittedOperational],
  );
  const chosenName = pendingReport.startsWith('financial:')
    ? allowedFinancialViews.find((item) => item.key === pendingReport.slice('financial:'.length))
    : permittedOperational.find((item) => item.key === pendingReport);
  const chosenLabel = chosenName
    ? ('title' in chosenName ? (lang === 'ar' ? chosenName.title : chosenName.titleEn) : (lang === 'ar' ? chosenName.ar : chosenName.en))
    : (lang === 'ar' ? 'اختر تقريرًا' : 'Choose a report');
  const isAr = lang === 'ar';
  const reportList = (
    <div className="overflow-hidden rounded-xl border border-ui-border bg-ui-surface shadow-ui-sm" data-testid="premier-reports-directory">
      <div className="border-b border-ui-border bg-ui-surface p-3">
        <div className="mb-3 flex items-center justify-between gap-2">
          <span className="text-sm font-black text-ui-text">{isAr ? 'المفضلة والتقارير' : 'Favorites & reports'}</span>
          <Star className="h-5 w-5 text-amber-500" aria-hidden="true" />
        </div>
        <label className="relative block">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ui-muted" />
          <span className="sr-only">{isAr ? 'ابحث عن تقرير' : 'Search reports'}</span>
          <input
            type="search"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={isAr ? 'ابحث عن تقرير أو مجال عمل...' : 'Find a report...'}
            className="h-10 w-full rounded-lg border border-ui-border bg-ui-page-alt ps-9 pe-3 text-sm text-ui-text outline-none focus-visible:ring-2 focus-visible:ring-ui-ring"
          />
        </label>
        <div className="mt-3 flex gap-1 overflow-x-auto pb-1 lg:flex-wrap">
          <button
            type="button"
            onClick={() => setActiveCategory('all')}
            className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${activeCategory === 'all' ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-page-alt text-ui-muted hover:text-ui-text'}`}
          >
            {isAr ? 'جميع الأقسام' : 'All'}
          </button>
          {permittedCategories.map(([key, category]) => (
            <button
              type="button"
              key={key}
              onClick={() => setActiveCategory(key)}
              className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${activeCategory === key ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-page-alt text-ui-muted hover:text-ui-text'}`}
            >
              {isAr ? category.title : category.titleEn}
            </button>
          ))}
        </div>
      </div>
      <div className="max-h-[min(76vh,760px)] overflow-y-auto p-2">
        {filteredOperational.map((report) => {
          const selected = pendingReport === report.key;
          return (
            <div key={report.key} className={`group mb-1 flex items-center rounded-lg transition ${selected ? 'bg-ui-primary/10' : 'hover:bg-ui-page-alt'}`}>
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => selectOperational(report.key)}
                className={`min-w-0 flex-1 px-3 py-2.5 text-start ${selected ? 'text-ui-primary' : 'text-ui-text'}`}
              >
                <span className="block truncate text-xs font-bold">{isAr ? report.title : report.titleEn}</span>
                <span className="mt-0.5 block truncate text-[11px] text-ui-muted">{isAr ? report.description : report.descriptionEn}</span>
              </button>
              <button
                type="button"
                onClick={() => toggleFavorite(report.key)}
                aria-label={favorites.includes(report.key) ? (isAr ? 'إزالة من المفضلة' : 'Remove favorite') : (isAr ? 'إضافة للمفضلة' : 'Add favorite')}
                className="shrink-0 rounded-lg p-2 text-ui-muted hover:text-ui-primary"
              >
                <Star className={`h-4 w-4 ${favorites.includes(report.key) ? 'fill-current text-ui-primary' : ''}`} />
              </button>
            </div>
          );
        })}
        {filteredFinancial.map((report) => {
          const selected = pendingReport === `financial:${report.key}`;
          return (
            <button
              key={report.key}
              type="button"
              aria-current={selected ? 'page' : undefined}
              onClick={() => selectFinancial(report.key)}
              className={`mb-1 block w-full rounded-lg px-3 py-2.5 text-start text-xs font-bold transition ${selected ? 'bg-ui-primary/10 text-ui-primary' : 'text-ui-text hover:bg-ui-page-alt'}`}
            >
              {isAr ? report.ar : report.en}
            </button>
          );
        })}
        {filteredOperational.length === 0 && filteredFinancial.length === 0 && (
          <p className="px-3 py-8 text-center text-sm text-ui-muted">{isAr ? 'لا توجد تقارير متاحة بهذه الصلاحيات أو الفلاتر' : 'No reports available for this search or permissions'}</p>
        )}
      </div>
    </div>
  );

  return (
    <section className="space-y-5" dir={isAr ? 'rtl' : 'ltr'} data-testid="unified-reports-center">
      <PageHeader title={isAr ? 'التقارير' : 'Reports'}
        subtitle={isAr ? 'ملخص مجمع مباشر' : 'Live summary'}
        primaryAction={
          <button type="button" onClick={applyOverviewDates} disabled={!defaultReport} data-testid="apply-overview-dates"
            aria-label={isAr ? 'عرض التقرير التفصيلي' : 'View detailed report'}
            className="inline-flex h-9 items-center gap-1.5 rounded-full bg-ui-primary px-3 text-xs font-bold text-ui-primary-fg shadow-ui-sm transition hover:opacity-95 disabled:opacity-50 sm:h-10 sm:px-4 sm:text-sm">
            <span className="lg:hidden">{isAr ? 'التفصيلي' : 'Open'}</span>
            <span className="hidden lg:inline">{isAr ? 'عرض التقرير التفصيلي' : 'View detailed report'}</span>
          </button>
        }
        actions={<div className="grid gap-2" data-testid="reports-header-actions">
          <button type="button" data-testid="toggle-reports-directory" aria-expanded={showDirectory} aria-haspopup="dialog"
            aria-controls="reports-type-directory" onClick={() => { setFiltersOpen(false); setShowDirectory((open) => !open); }}
            className="inline-flex min-h-10 max-w-full items-center gap-2 rounded-lg border border-ui-border px-3 text-xs font-semibold text-ui-text">
            <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="sr-only">{isAr ? 'نوع التقرير' : 'Report type'}</span>
            <span data-testid="reports-selected-type">{chosenLabel}</span>
            <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
          <div className="flex flex-wrap items-center gap-1 rounded-lg border border-ui-border bg-ui-page-alt p-1" role="group" aria-label={isAr ? 'فترات سريعة' : 'Quick periods'}>
            {([1, 7, 30] as const).map((days) => {
              const today = businessDateISO();
              const start = addIsoDays(today, 1 - days);
              const active = dateRange.from === start && dateRange.to === today;
              const label = days === 1 ? (isAr ? 'اليوم' : 'Today') : (isAr ? `${days} أيام` : `${days}d`);
              return (
                <button
                  key={days}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setDraftFrom(start);
                    setDraftTo(today);
                    setDateRange({ from: start, to: today });
                    setOverviewRun((v) => v + 1);
                    setPeriodError(false);
                  }}
                  className={`min-h-8 rounded-md px-2.5 text-xs font-bold transition ${active ? 'bg-ui-text text-ui-surface shadow-ui-sm' : 'text-ui-muted hover:text-ui-text'}`}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <span className="max-w-56 truncate rounded-lg border border-ui-border bg-ui-surface px-3 py-2 text-xs text-ui-muted" data-testid="reports-applied-range" dir="ltr">
            {dateRange.from} — {dateRange.to}
          </span>
          {!hasReportWorkspaceTabs && permittedOperational.some(report => report.key === 'component_consumption' || report.key === 'raw_material_consumption' || report.key === 'top_consumed_components') && (
            <button type="button" data-testid="open-consumption-workspace"
              onClick={() => navigate('/reports/consumption')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ui-border px-3 text-xs font-bold text-ui-text">
              {isAr ? 'تقارير الاستهلاك' : 'Consumption reports'}
            </button>
          )}
          {!hasReportWorkspaceTabs && permittedOperational.some(report => ['sales', 'purchases', 'expenses', 'financial_reconciliation', 'profit'].includes(report.key)) && (
            <button type="button" data-testid="open-month-review"
              onClick={() => navigate('/reports/month-review')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ui-border px-3 text-xs font-bold text-ui-text">
              {isAr ? 'مراجعة الشهر' : 'Month-end review'}
            </button>
          )}
          <button type="button" data-testid="toggle-reports-filters" aria-expanded={filtersOpen} aria-haspopup="dialog"
            aria-controls="reports-filters-popup" onClick={() => { setShowDirectory(false); setFiltersOpen((open) => !open); }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ui-border px-3 text-xs font-bold text-ui-text">
            <SlidersHorizontal className="h-4 w-4" />{isAr ? 'الفلاتر' : 'Filters'}<ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>}
      />
      <Modal open={filtersOpen} onClose={() => setFiltersOpen(false)} title={isAr ? 'الفترة والفرع' : 'Dates and branch'} manageFocus>
        <div id="reports-filters-popup" data-testid="reports-filters-popup" dir={isAr ? 'rtl' : 'ltr'}>
          <div className="mb-3 flex flex-wrap gap-2" role="group" aria-label={isAr ? 'فترات سريعة' : 'Quick date ranges'}>
            {([1, 7, 30, 90] as const).map((days) => {
              const today = businessDateISO();
              const start = addIsoDays(today, 1 - days);
              const selected = draftFrom === start && draftTo === today;
              const label = days === 1 ? (isAr ? 'اليوم' : 'Today') : (isAr ? `آخر ${days} يوم` : `Last ${days} days`);
              return (
                <button type="button" key={days} aria-pressed={selected} onClick={() => {
                  setDraftFrom(start);
                  setDraftTo(today);
                  setPeriodError(false);
                }} className="rounded-lg border border-ui-border px-3 py-2 text-xs font-bold aria-pressed:bg-ui-primary-soft">
                  {label}
                </button>
              );
            })}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs font-semibold text-ui-muted">
              {isAr ? 'من تاريخ' : 'From'}
              <input type="date" value={draftFrom} onChange={(event) => setDraftFrom(event.target.value)}
                className="h-10 w-full rounded-lg border border-ui-border bg-ui-page-alt px-2 text-xs text-ui-text" />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-ui-muted">
              {isAr ? 'إلى تاريخ' : 'To'}
              <input type="date" value={draftTo} onChange={(event) => setDraftTo(event.target.value)}
                className="h-10 w-full rounded-lg border border-ui-border bg-ui-page-alt px-2 text-xs text-ui-text" />
            </label>
            <label className="flex flex-col gap-1 text-xs font-semibold text-ui-muted sm:col-span-2">
              {isAr ? 'نطاق الفروع' : 'Branch scope'}
              <select value={branchScope.allBranchesSelected ? '__all' : branchScope.selectedBranchIds.length === 1 ? branchScope.selectedBranchIds[0] : '__selected'}
                onChange={(event) => {
                  if (event.target.value === '__all') branchScope.setAllBranches(true);
                  else if (event.target.value !== '__selected') branchScope.setSelectedBranchIds([event.target.value]);
                }}
                className="h-10 w-full rounded-lg border border-ui-border bg-ui-page-alt px-2 text-xs text-ui-text">
                <option value="__all">{isAr ? 'جميع الفروع المصرح بها' : 'All authorized branches'}</option>
                {!branchScope.allBranchesSelected && branchScope.selectedBranchIds.length > 1 && <option value="__selected">{isAr ? 'الفروع المحددة' : 'Selected branches'}</option>}
                {branchScope.organizationBranches.map((item) => <option key={item.id} value={item.id}>{isAr ? item.name : (item.name_en || item.name)}</option>)}
              </select>
            </label>
          </div>
          <button type="button" onClick={() => {
            if (!datesAreAllowed()) return;
            setDateRange({ from: draftFrom, to: draftTo }); setOverviewRun((v) => v + 1); setPeriodError(false); setFiltersOpen(false);
          }} data-testid="apply-summary-filters"
            className="mt-3 w-full rounded-lg bg-ui-primary px-3 py-2.5 text-xs font-black text-ui-primary-fg">
            {isAr ? 'تحديث الملخص المجمع' : 'Refresh summary'}
          </button>
          {periodError && <p role="alert" className="mt-2 text-xs text-ui-danger">
            {isAr ? 'الفترة غير صالحة أو خارج حدود تاريخ التقارير المسموح.' : 'Invalid period or outside authorized history.'}
          </p>}
        </div>
      </Modal>
      {periodError && !filtersOpen && <p role="alert" className="rounded-lg border border-ui-danger/30 bg-ui-danger-soft px-4 py-2 text-xs text-ui-danger">
        {isAr ? 'الفترة غير صالحة أو خارج حدود تاريخ التقارير المسموح.' : 'Invalid period or outside authorized history.'}
      </p>}
      <div className="relative min-w-0">
        <Modal open={showDirectory} onClose={() => setShowDirectory(false)} title={isAr ? 'نوع التقرير' : 'Report type'} manageFocus>
          <div id="reports-type-directory" dir={isAr ? 'rtl' : 'ltr'} data-testid="reports-collapsible-directory">
            {reportList}
          </div>
        </Modal>
        <main dir={isAr ? 'rtl' : 'ltr'} className="min-w-0 space-y-3" data-testid="premier-reports-content">
          {(
            <ReportsShowcase
              isAr={isAr}
              allowedReportTypes={allowedReportTypes}
              canViewIncome={canFinancial && businessFinancialViewAllowed(runtime, 'income')}
              verifiedIncome={verifiedIncome?.scopeKey === branchScope.scopeKey && verifiedIncome.from === dateRange.from && verifiedIncome.to === dateRange.to ? verifiedIncome : null}
              hasAuthorizedBranches={branchScope.selectedBranchIds.length > 0}
              from={dateRange.from}
              to={dateRange.to}
              key={overviewRun}
            />
          )}
          {canFinancial && businessFinancialViewAllowed(runtime, 'income') && (
            <ReportsExecutiveKpis controlledFrom={dateRange.from} controlledTo={dateRange.to} onVerifiedTotal={setVerifiedIncome} />
          )}
        </main>
      </div>

    </section>
  );
}
