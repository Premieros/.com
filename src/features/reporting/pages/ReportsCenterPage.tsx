import { PageHeader } from '@/components/PageHeader';
import { Modal } from '@/components/Modal';
import { useCallback, useMemo, useState } from 'react';
import { Search, Star, LayoutGrid, SlidersHorizontal, ChevronDown } from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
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

function validDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T12:00:00Z`))
    && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;
}

export function ReportsCenterPage() {
  const can = useCan();
  const branchScope = useBranchScope();
  const history = useHistoryAccess();
  const [params, setParams] = useSearchParams();
  const today = businessDateISO();
  const requestedFrom = params.get('from');
  const requestedTo = params.get('to');
  const dateRange = requestedFrom && requestedTo && validDate(requestedFrom) && validDate(requestedTo) && requestedFrom <= requestedTo
    ? history.clampRange(requestedFrom, requestedTo)
    : history.clampRange(addIsoDays(today, -6), today);
  const [draftFrom, setDraftFrom] = useState(dateRange.from);
  const [draftTo, setDraftTo] = useState(dateRange.to);
  const [periodError, setPeriodError] = useState(false);
  const [overviewRun, setOverviewRun] = useState(0);
  const [verifiedIncome, setVerifiedIncome] = useState<IncomeKpiVerified | null>(null);
  const { lang } = useLanguage();
  const { runtime } = useOrganizationModules();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const hasReportsSidebar = pathname === '/reports' && can('reports.view');
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<ReportCategory | 'all'>('all');
  const [favorites, setFavorites] = useState<string[]>(loadFavorites);
  const [showDirectory, setShowDirectory] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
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

  const canFinancial = can('reports.financial');

  const filteredOperational = useMemo(() => {
    const q = search.trim().toLowerCase();
    const categoryReports = (activeCategory === 'all' ? permittedOperational : permittedOperational.filter((item) => item.category === activeCategory))
      .filter(item => !favoritesOnly || favorites.includes(item.key));
    if (!q) return categoryReports;
    return categoryReports.filter((report) =>
      report.title.toLowerCase().includes(q)
      || report.titleEn.toLowerCase().includes(q)
      || report.description.toLowerCase().includes(q)
      || report.descriptionEn.toLowerCase().includes(q)
      || report.key.toLowerCase().includes(q)
    );
  }, [search, activeCategory, permittedOperational, favoritesOnly, favorites]);

  const filteredFinancial = useMemo(() => {
    if (!canFinancial || (activeCategory !== 'all' && activeCategory !== 'financial')) return [];
    const allowed = FINANCIAL_REPORTS.filter((report) => businessFinancialViewAllowed(runtime, report.key)
      && (!favoritesOnly || favorites.includes(`financial:${report.key}`)));
    const q = search.trim().toLowerCase();
    if (!q) return allowed;
    return allowed.filter((report) =>
      report.ar.toLowerCase().includes(q)
      || report.en.toLowerCase().includes(q)
      || report.key.toLowerCase().includes(q)
    );
  }, [search, activeCategory, canFinancial, runtime, favoritesOnly, favorites]);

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
    if (!validDate(draftFrom) || !validDate(draftTo) || draftFrom > draftTo) {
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
    setParams({ from: draftFrom, to: draftTo }, { replace: true });
    if (dateRange.from === draftFrom && dateRange.to === draftTo) setOverviewRun((value) => value + 1);
    setFiltersOpen(false);
  };

  const selectOverviewPeriod = (days: number) => {
    const next = history.clampRange(addIsoDays(today, 1 - days), today);
    setPeriodError(false);
    setParams({ from: next.from, to: next.to }, { replace: true });
    if (dateRange.from === next.from && dateRange.to === next.to) setOverviewRun(value => value + 1);
  };

  const openReport = (report: { type: ReportType } | { section: 'financial'; view: FinancialView }) => {
    setShowDirectory(false);
    navigate(`/reports/view?${new URLSearchParams({ ...report, from: dateRange.from, to: dateRange.to })}`);
  };

  const allowedReportTypes = useMemo(
    () => new Set(permittedOperational.map((report) => report.key)),
    [permittedOperational],
  );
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
        <div className="mt-3 flex flex-wrap gap-1.5">
          <button type="button" aria-pressed={favoritesOnly} data-testid="reports-favorites-only"
            onClick={() => setFavoritesOnly(value => !value)}
            className="inline-flex items-center gap-1 rounded-lg border border-ui-border px-2.5 py-1.5 text-xs font-semibold text-ui-text aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary">
            <Star className="h-3.5 w-3.5" aria-hidden="true" />{isAr ? 'المفضلة فقط' : 'Favorites only'}
          </button>
          <span className="self-center text-xs text-ui-muted" data-testid="reports-directory-count">{filteredOperational.length + filteredFinancial.length} {isAr ? 'تقرير' : 'reports'}</span>
        </div>
        <div className="mt-3 flex gap-1 overflow-x-auto pb-1 lg:flex-wrap">
          <button
            type="button"
            aria-pressed={activeCategory === 'all'}
            onClick={() => setActiveCategory('all')}
            className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${activeCategory === 'all' ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-page-alt text-ui-muted hover:text-ui-text'}`}
          >
            {isAr ? 'جميع الأقسام' : 'All'}
          </button>
          {permittedCategories.map(([key, category]) => (
            <button
              type="button"
              key={key}
              aria-pressed={activeCategory === key}
              onClick={() => setActiveCategory(key)}
              className={`shrink-0 rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${activeCategory === key ? 'bg-ui-primary text-ui-primary-fg' : 'bg-ui-page-alt text-ui-muted hover:text-ui-text'}`}
            >
              {isAr ? category.title : category.titleEn}
            </button>
          ))}
        </div>
      </div>
      <div className="max-h-[min(76vh,760px)] overflow-y-auto p-2">
        {permittedCategories.map(([categoryKey, category]) => {
          const group = filteredOperational.filter(report => report.category === categoryKey);
          if (group.length === 0) return null;
          return <section key={categoryKey} className="mb-3" aria-label={isAr ? category.title : category.titleEn}>
            <h3 className="px-3 py-2 text-xs font-bold text-ui-muted border-b border-ui-border">{isAr ? category.title : category.titleEn}</h3>
            {group.map((report) => (
            <div key={report.key} className="group mb-1 flex items-center rounded-lg transition hover:bg-ui-page-alt">
              <button
                type="button"
                onClick={() => openReport({ type: report.key })}
                className="min-w-0 flex-1 px-3 py-2.5 text-start text-ui-text"
              >
                <span className="block truncate text-xs font-bold">{isAr ? report.title : report.titleEn}</span>
                <span className="mt-0.5 block truncate text-[11px] text-ui-muted">{isAr ? report.description : report.descriptionEn}</span>
              </button>
              <button
                type="button"
                onClick={() => toggleFavorite(report.key)}
                aria-pressed={favorites.includes(report.key)}
                aria-label={favorites.includes(report.key) ? (isAr ? 'إزالة من المفضلة' : 'Remove favorite') : (isAr ? 'إضافة للمفضلة' : 'Add favorite')}
                className="shrink-0 rounded-lg p-2 text-ui-muted hover:text-ui-primary"
              >
                <Star className={`h-4 w-4 ${favorites.includes(report.key) ? 'fill-current text-ui-primary' : ''}`} />
              </button>
            </div>
            ))}
          </section>;
        })}
        {filteredFinancial.length > 0 && <section className="mb-3" aria-label={isAr ? 'التقارير المالية' : 'Financial reports'}>
          <h3 className="px-3 py-2 text-xs font-bold text-ui-muted border-b border-ui-border">{isAr ? 'التقارير المالية' : 'Financial reports'}</h3>
          {filteredFinancial.map((report) => (
            <div key={report.key} className="flex items-center rounded-lg hover:bg-ui-page-alt">
              <button type="button" onClick={() => openReport({ section: 'financial', view: report.key })}
                className="min-w-0 flex-1 rounded-lg px-3 py-2.5 text-start text-xs font-bold text-ui-text">
                {isAr ? report.ar : report.en}
              </button>
              <button type="button" onClick={() => toggleFavorite(`financial:${report.key}`)}
                aria-pressed={favorites.includes(`financial:${report.key}`)}
                aria-label={favorites.includes(`financial:${report.key}`) ? (isAr ? 'إزالة من المفضلة' : 'Remove favorite') : (isAr ? 'إضافة للمفضلة' : 'Add favorite')}
                className="shrink-0 rounded-lg p-2 text-ui-muted hover:text-ui-primary">
                <Star className={`h-4 w-4 ${favorites.includes(`financial:${report.key}`) ? 'fill-current text-ui-primary' : ''}`} />
              </button>
            </div>
          ))}
        </section>}
        {filteredOperational.length === 0 && filteredFinancial.length === 0 && (
          <p className="px-3 py-8 text-center text-sm text-ui-muted">{isAr ? 'لا توجد تقارير متاحة بهذه الصلاحيات أو الفلاتر' : 'No reports available for this search or permissions'}</p>
        )}
      </div>
    </div>
  );

  return (
    <section className="space-y-3" dir={isAr ? 'rtl' : 'ltr'} data-testid="unified-reports-center">
      <PageHeader title={isAr ? 'التقارير' : 'Reports'}
        subtitle={isAr ? 'ملخص مجمع مباشر' : 'Live summary'}
        actions={<div className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="reports-header-actions">
          <button type="button" data-testid="toggle-reports-directory" aria-expanded={showDirectory} aria-haspopup="dialog"
            aria-controls="reports-type-directory" onClick={() => setShowDirectory(true)}
            className="inline-flex min-h-10 min-w-0 items-center gap-1.5 rounded-full bg-ui-primary px-2.5 text-xs font-bold text-ui-primary-fg sm:px-3">
            <LayoutGrid className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{isAr ? 'اختر تقريرًا' : 'Choose a report'}</span>
            <ChevronDown className="hidden h-3.5 w-3.5 shrink-0 sm:block" aria-hidden="true" />
          </button>
          {!hasReportsSidebar && permittedOperational.some(report => report.key === 'component_consumption' || report.key === 'raw_material_consumption' || report.key === 'top_consumed_components') && (
            <button type="button" data-testid="open-consumption-workspace"
              onClick={() => navigate('/reports/consumption')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ui-border px-3 text-xs font-bold text-ui-text">
              {isAr ? 'تقارير الاستهلاك' : 'Consumption reports'}
            </button>
          )}
          {!hasReportsSidebar && permittedOperational.some(report => ['sales', 'purchases', 'expenses', 'financial_reconciliation', 'profit'].includes(report.key)) && (
            <button type="button" data-testid="open-month-review"
              onClick={() => navigate('/reports/month-review')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ui-border px-3 text-xs font-bold text-ui-text">
              {isAr ? 'مراجعة الشهر' : 'Month-end review'}
            </button>
          )}
          <div className="inline-flex max-w-full flex-wrap items-center gap-1" role="group" aria-label={isAr ? 'الفترة' : 'Date range'}>
            {([1, 7, 30, 90] as const).map(days => {
              const { from, to } = history.clampRange(addIsoDays(today, 1 - days), today);
              return <button type="button" key={days}
                aria-pressed={dateRange.from === from && dateRange.to === to}
                onClick={() => selectOverviewPeriod(days)}
                className="min-h-10 rounded-lg border border-ui-border bg-ui-surface px-2.5 text-xs font-semibold text-ui-text aria-pressed:border-ui-primary aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary">
                {days === 1 ? (isAr ? 'اليوم' : 'Today') : (isAr ? `${days} يوم` : `${days} days`)}
              </button>;
            })}
          </div>
          <button type="button" data-testid="toggle-reports-filters" aria-expanded={filtersOpen} aria-haspopup="dialog"
            aria-controls="reports-filters-popup" onClick={() => {
              setDraftFrom(dateRange.from);
              setDraftTo(dateRange.to);
              setPeriodError(false);
              setFiltersOpen(true);
            }}
            className="inline-flex min-h-10 min-w-0 items-center gap-1.5 rounded-full border border-ui-border bg-ui-surface px-2.5 text-xs font-bold text-ui-text sm:px-3">
            <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="truncate">{isAr ? 'فترة مخصّصة' : 'Custom dates'}</span>
            <span className="hidden truncate font-medium text-ui-muted md:inline" data-testid="reports-applied-range" dir="ltr">
              {dateRange.from} — {dateRange.to}
            </span>
          </button>
        </div>}
      />
      <Modal open={filtersOpen} onClose={() => setFiltersOpen(false)} title={isAr ? 'فترة مخصّصة' : 'Custom dates'} manageFocus>
        <div id="reports-filters-popup" data-testid="reports-filters-popup" dir={isAr ? 'rtl' : 'ltr'}>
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
          </div>
          <button type="button" onClick={() => { selectOverviewPeriod(7); setFiltersOpen(false); }}
            className="mt-3 min-h-10 px-2 text-xs font-semibold text-ui-primary">
            {isAr ? 'استعادة الفترة الافتراضية' : 'Reset to default dates'}
          </button>
          <button type="button" onClick={applyOverviewDates} data-testid="apply-summary-filters"
            className="mt-3 w-full rounded-lg bg-ui-primary px-3 py-2.5 text-xs font-black text-ui-primary-fg">
            {isAr ? 'تطبيق الفترة' : 'Apply date range'}
          </button>
          {periodError && <p role="alert" className="mt-2 text-xs text-ui-danger">
            {isAr ? 'الفترة غير صالحة أو خارج حدود تاريخ التقارير المسموح.' : 'Invalid period or outside authorized history.'}
          </p>}
        </div>
      </Modal>
      <div className="relative min-w-0">
        <Modal open={showDirectory} onClose={() => setShowDirectory(false)} title={isAr ? 'نوع التقرير' : 'Report type'} manageFocus>
          <div id="reports-type-directory" dir={isAr ? 'rtl' : 'ltr'} data-testid="reports-collapsible-directory">
            {showDirectory && reportList}
          </div>
        </Modal>
        <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(240px,280px)_minmax(0,1fr)]" data-testid="reports-workspace-layout">
          {!showDirectory && <aside className="hidden min-w-0 xl:block" aria-label={isAr ? 'دليل التقارير' : 'Report directory'} data-testid="reports-inline-directory">{reportList}</aside>}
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
      </div>

    </section>
  );
}
