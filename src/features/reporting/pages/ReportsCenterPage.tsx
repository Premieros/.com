import { PageHeader } from '@/components/PageHeader';
import { Modal } from '@/components/Modal';
import { useCallback, useMemo, useRef, useState } from 'react';
import { Search, Star, SlidersHorizontal } from 'lucide-react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useCan, type Permission } from '@/lib/permissions';
import { useBranchScope } from '@/lib/branchScope';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { addIsoDays, businessDateISO } from '@/lib/businessTime';
import { REPORT_DATE_PRESETS, reportDatePreset } from '../reportDatePresets';
import { reportCalendarMonth, selectReportCalendarDay } from '../reportCalendar';
import { ReportMonthCalendar } from '../components/ReportMonthCalendar';
import { ReportAnchoredPopover } from '../components/ReportAnchoredPopover';
import { useLanguage } from '@/context/LanguageContext';
import { REPORT_REGISTRY, REPORT_CATEGORIES, type ReportCategory } from '../reportRegistry';
import { FINANCIAL_REPORTS, SPECIAL_REPORTS, type ReportSelection } from '../reportSelection';
import { ReportTypeSelect } from '../components/ReportTypeSelect';
import { ReportFullPage } from './ReportFullPage';
import { APP_ROUTES } from '@/core/navigation/routes';
import '../components/odooReportWorkspace.css';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { businessFinancialViewAllowed, businessReportAllowed } from '@/core/organizations/businessRuntime';

// Reuse the same registry, permissions and report loaders used by the
// operational screens. No shadow reporting engine or summary SQL is created.
const FAVORITES_KEY = 'premire_report_favorites';

function loadFavorites(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(FAVORITES_KEY) || '[]');
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
  } catch { return []; }
}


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
  const { lang } = useLanguage();
  const { runtime, canAccessPath } = useOrganizationModules();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const selectionKey = params.get('section') ? `${params.get('section')}:${params.get('view') ?? ''}` : params.get('type') || 'overview';
  const hasSelection = selectionKey !== 'overview';
  const periodKey = `${selectionKey}:${requestedFrom ?? ''}:${requestedTo ?? ''}`;
  const [appliedResultPeriod,setAppliedResultPeriod] = useState<{ key:string; from:string; to:string } | null>(null);
  const rememberResultPeriod=useCallback((range:{from:string;to:string})=>setAppliedResultPeriod(old=>old?.key===periodKey && old.from===range.from && old.to===range.to ? old : {key:periodKey,...range}),[periodKey]);
  const [search, setSearch] = useState('');
  const [activeCategory, setActiveCategory] = useState<ReportCategory | 'all'>('all');
  const [favorites, setFavorites] = useState<string[]>(loadFavorites);
  const [showDirectory, setShowDirectory] = useState(false);
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const dateAnchor=useRef<HTMLButtonElement>(null);
  const [calendarMonth,setCalendarMonth]=useState(()=>reportCalendarMonth(dateRange.to)??today.slice(0,7));
  const [choosingEnd,setChoosingEnd]=useState(false);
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
  const permittedFinancial = canFinancial ? FINANCIAL_REPORTS.filter(report=>businessFinancialViewAllowed(runtime, report.key)) : [];
  const permittedSpecial = SPECIAL_REPORTS.filter(report => report.key === 'peak_hours'
    ? can('reports.view') && can('pos.view') && canAccessPath(APP_ROUTES.orderHours)
    : can('reports.view') && can('reports.costing') && canAccessPath(APP_ROUTES.consumptionReport) && businessReportAllowed(runtime,'raw_material_consumption','inventory'));
  const selectedSpecial = permittedSpecial.find(report=>`special:${report.key}`===selectionKey)?.key;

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
    setFiltersOpen(false);
  };

  const selectOverviewPeriod = (days: number) => {
    const next = history.clampRange(addIsoDays(today, 1 - days), today);
    setPeriodError(false);
    setParams({ from: next.from, to: next.to }, { replace: true });
    setFiltersOpen(false);
  };

  const openReport = (report: ReportSelection | null) => {
    setShowDirectory(false);
    setFiltersOpen(false);
    const dates = appliedResultPeriod?.key === periodKey ? appliedResultPeriod : dateRange;
    const route = pathname === '/reports/view' ? pathname : '/reports';
    navigate(`${route}?${new URLSearchParams({ ...(report ?? {}), from:dates.from, to:dates.to })}`);
  };

  const isAr = lang === 'ar';
  const filteredSpecial = activeCategory==='all' ? permittedSpecial.filter(report=>(!favoritesOnly || favorites.includes(`special:${report.key}`)) && [report.ar,report.en,report.key].some(value=>value.toLowerCase().includes(search.trim().toLowerCase()))) : [];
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
        <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={isAr?'مسارات المراجعة المتخصصة':'Specialist review workflows'}>
          {canAccessPath(APP_ROUTES.consumptionReport) && can('reports.view') && permittedOperational.some(report => report.key === 'component_consumption' || report.key === 'raw_material_consumption' || report.key === 'top_consumed_components') && (
            <button type="button" data-testid="open-consumption-workspace"
              onClick={() => navigate('/reports/consumption')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ui-border px-3 text-xs font-bold text-ui-text">
              {isAr ? 'تقارير الاستهلاك' : 'Consumption reports'}
            </button>
          )}
          {canAccessPath(APP_ROUTES.monthReview) && can('reports.view') && permittedOperational.some(report => ['sales', 'purchases', 'expenses', 'financial_reconciliation', 'profit'].includes(report.key)) && (
            <button type="button" data-testid="open-month-review"
              onClick={() => navigate('/reports/month-review')}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-ui-border px-3 text-xs font-bold text-ui-text">
              {isAr ? 'مراجعة نهاية الشهر' : 'Month-end review'}
            </button>
          )}
        </div>
        <div className="mt-3 flex flex-wrap gap-1.5">
          <button type="button" aria-pressed={favoritesOnly} data-testid="reports-favorites-only"
            onClick={() => setFavoritesOnly(value => !value)}
            className="inline-flex items-center gap-1 rounded-lg border border-ui-border px-2.5 py-1.5 text-xs font-semibold text-ui-text aria-pressed:bg-ui-primary-soft aria-pressed:text-ui-primary">
            <Star className="h-3.5 w-3.5" aria-hidden="true" />{isAr ? 'المفضلة فقط' : 'Favorites only'}
          </button>
          <span className="self-center text-xs text-ui-muted" data-testid="reports-directory-count">{filteredOperational.length + filteredFinancial.length + filteredSpecial.length} {isAr ? 'تقرير' : 'reports'}</span>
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
        {filteredSpecial.length > 0 && <section className="mb-3">
          <h3 className="px-3 py-2 text-xs font-bold text-ui-muted border-b border-ui-border">{isAr?'تقارير متخصصة':'Specialized reports'}</h3>
          {filteredSpecial.map(report=><div key={report.key} className="flex items-center rounded-lg hover:bg-ui-page-alt">
            <button type="button" onClick={()=>openReport({section:'special',view:report.key})} className="min-w-0 flex-1 px-3 py-2 text-start text-xs font-bold">{isAr?report.ar:report.en}</button>
            <button type="button" onClick={()=>toggleFavorite(`special:${report.key}`)} aria-pressed={favorites.includes(`special:${report.key}`)}
              aria-label={favorites.includes(`special:${report.key}`)?(isAr?'إزالة من المفضلة':'Remove favorite'):(isAr?'إضافة للمفضلة':'Add favorite')} className="shrink-0 p-2"><Star className={`h-4 w-4 ${favorites.includes(`special:${report.key}`)?'fill-current text-ui-primary':''}`} /></button>
          </div>)}
        </section>}
        {filteredOperational.length === 0 && filteredFinancial.length === 0 && filteredSpecial.length === 0 && (
          <p className="px-3 py-8 text-center text-sm text-ui-muted">{isAr ? 'لا توجد تقارير متاحة بهذه الصلاحيات أو الفلاتر' : 'No reports available for this search or permissions'}</p>
        )}
      </div>
    </div>
  );

  return (
    <section className="space-y-3" dir={isAr ? 'rtl' : 'ltr'} data-testid="unified-reports-center">
      <PageHeader title={isAr ? 'التقارير' : 'Reports'}
        subtitle={isAr ? 'اختر التقرير المطلوب' : 'Choose a report'}
        primaryAction={<div data-testid="report-picker-row" className="flex min-w-0 max-w-full flex-nowrap items-center gap-1.5">
          <ReportTypeSelect isAr={isAr} value={selectionKey} operational={permittedOperational} financial={permittedFinancial} special={permittedSpecial} onPick={openReport} />
          <button type="button" data-testid="toggle-reports-directory" aria-expanded={showDirectory} aria-haspopup="dialog"
          aria-controls="reports-type-directory" onClick={() => setShowDirectory(true)}
          aria-label={isAr ? 'اختر التقرير' : 'Select report'}
          className="inline-flex h-10 shrink-0 min-w-0 items-center justify-between gap-2 rounded-lg border border-ui-border-strong bg-ui-surface px-2.5 text-sm font-bold text-ui-text focus-visible:ring-2 focus-visible:ring-ui-ring">
          <span className="sr-only sm:not-sr-only">{isAr ? 'بحث ومفضلة' : 'Find & favorites'}</span>
          <Search className="h-4 w-4 shrink-0" aria-hidden="true" />
          </button>
        </div>}
        actions={<div className="flex min-w-0 flex-nowrap items-center gap-1.5" data-testid="reports-header-actions" data-report-page-tools="true">
          {hasSelection && <button type="button" data-testid="report-back-to-center" aria-label={isAr?'العودة إلى التقارير':'Back to reports'} onClick={()=>openReport(null)} className="inline-flex min-h-9 items-center rounded-lg border border-ui-border px-3 text-xs font-bold">{isAr?'مسح الاختيار':'Clear selection'}</button>}
          {!hasSelection && <button ref={dateAnchor} type="button" data-testid="toggle-reports-filters" aria-expanded={filtersOpen} aria-haspopup="dialog"
            aria-controls="reports-filters-popup" onClick={() => {
              if(filtersOpen){setFiltersOpen(false);return;}
              setDraftFrom(dateRange.from);setDraftTo(dateRange.to);
              setCalendarMonth(reportCalendarMonth(dateRange.to)??today.slice(0,7));setChoosingEnd(false);
              setPeriodError(false);setFiltersOpen(true);
            }}
            className="inline-flex min-h-10 min-w-0 items-center gap-1.5 rounded-full border border-ui-border bg-ui-surface px-2.5 text-xs font-bold text-ui-text sm:px-3">
            <SlidersHorizontal className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span className="sr-only">{isAr ? 'فترة مخصّصة' : 'Custom dates'}</span>
            <span className="truncate font-medium text-ui-text" data-testid="reports-applied-range" dir="ltr">
              {dateRange.from} — {dateRange.to}
            </span>
          </button>}
        </div>}
      />
      <ReportAnchoredPopover open={filtersOpen} anchor={dateAnchor} onClose={() => setFiltersOpen(false)} title={isAr ? 'فترة مخصّصة' : 'Custom dates'} rtl={isAr} width={410}>
        <div id="reports-filters-popup" data-testid="reports-filters-popup" className="report-date-popup" dir={isAr?'rtl':'ltr'}>
          <div role="group" aria-label={isAr?'الفترات السريعة':'Quick periods'} className="report-date-preset-rail">
            {REPORT_DATE_PRESETS.slice(0,6).map(preset=><button key={preset.key} type="button" data-testid={'report-center-date-preset-'+preset.key}
              onClick={()=>{const next=reportDatePreset(preset.key);setDraftFrom(next.from);setDraftTo(next.to);setCalendarMonth(next.to.slice(0,7));setChoosingEnd(false);setPeriodError(false);}}
              className="report-date-preset">{isAr?preset.ar:preset.en}</button>)}
            <details className="report-extra-presets">
              <summary>{isAr?'فترات أخرى':'Other periods'}</summary>
              {REPORT_DATE_PRESETS.slice(6).map(preset=><button key={preset.key} type="button" data-testid={'report-center-date-preset-'+preset.key}
                onClick={()=>{const next=reportDatePreset(preset.key);setDraftFrom(next.from);setDraftTo(next.to);setCalendarMonth(next.to.slice(0,7));setChoosingEnd(false);setPeriodError(false);}}
                className="report-date-preset">{isAr?preset.ar:preset.en}</button>)}
              {([90] as number[]).map(days=>{
                const {from,to}=history.clampRange(addIsoDays(today,1-days),today);
                return <button type="button" key={days} aria-pressed={dateRange.from===from&&dateRange.to===to}
                  onClick={() => selectOverviewPeriod(days)} className="report-date-preset">{isAr?`${days} يوم`:`${days} days`}</button>;
              })}
            </details>
          </div>
          <ReportMonthCalendar month={calendarMonth} range={{from:draftFrom,to:draftTo}} minDate={history.minDate} isAr={isAr}
            onMonthChange={setCalendarMonth} onChoose={day=>{
              const next=selectReportCalendarDay(day,{from:draftFrom,to:draftTo},choosingEnd,false);
              setDraftFrom(next.range.from);setDraftTo(next.range.to);setChoosingEnd(next.choosingEnd);
              setCalendarMonth(day.slice(0,7));setPeriodError(false);
            }}/>
          <div className="report-date-footer">
            <p className="report-date-selection" aria-live="polite"><span>{choosingEnd?(isAr?'اختر تاريخ النهاية':'Choose an end date'):(isAr?'الفترة المختارة':'Selected range')}</span><strong dir="ltr">{draftFrom} — {draftTo}</strong></p>
            <details className="report-manual-dates"><summary data-testid="report-center-manual-date-toggle">{isAr?'إدخال التاريخ يدويًا':'Enter dates manually'}</summary>
              <div className="report-manual-date-inputs">
                <label>{isAr?'من تاريخ':'From'}<input type="date" value={draftFrom} onChange={event=>{setDraftFrom(event.target.value);const next=reportCalendarMonth(event.target.value);if(next)setCalendarMonth(next);setChoosingEnd(false);setPeriodError(false);}}/></label>
                <label>{isAr?'إلى تاريخ':'To'}<input type="date" value={draftTo} onChange={event=>{setDraftTo(event.target.value);const next=reportCalendarMonth(event.target.value);if(next)setCalendarMonth(next);setChoosingEnd(false);setPeriodError(false);}}/></label>
              </div>
            </details>
            <button type="button" onClick={() => { selectOverviewPeriod(7); setFiltersOpen(false); }} className="min-h-9 px-2 text-xs font-semibold text-ui-primary">{isAr?'استعادة الفترة الافتراضية':'Reset to default dates'}</button>
            <button type="button" onClick={applyOverviewDates} data-testid="apply-summary-filters" className="report-date-apply">{isAr?'تطبيق الفترة':'Apply date range'}</button>
            {periodError&&<p role="alert" className="text-xs text-ui-danger">{isAr?'الفترة غير صالحة أو خارج حدود تاريخ التقارير المسموح.':'Invalid period or outside authorized history.'}</p>}
          </div>
        </div>
      </ReportAnchoredPopover>
      <div className="relative min-w-0">
        <Modal open={showDirectory} onClose={() => setShowDirectory(false)} title={isAr ? 'نوع التقرير' : 'Report type'} manageFocus>
          <div id="reports-type-directory" dir={isAr ? 'rtl' : 'ltr'} data-testid="reports-collapsible-directory">
            {showDirectory && reportList}
          </div>
        </Modal>
        <div className="min-w-0" data-testid="reports-workspace-layout">
        <main dir={isAr ? 'rtl' : 'ltr'} className="min-w-0" data-testid="premier-reports-content">
          {hasSelection ? <ReportFullPage embedded allowedSpecial={selectedSpecial} onPeriodChange={rememberResultPeriod} /> : <p className="rounded-lg border border-ui-border bg-ui-surface px-4 py-3 text-sm text-ui-muted" role="status">
            {branchScope.loading
              ? (isAr ? 'جارٍ التحقق من نطاق الفروع المتاح.' : 'Checking your authorized branch scope.')
              : branchScope.selectedBranchIds.length === 0
                ? (isAr ? 'لا يوجد فرع مصرح به حاليًا لعرض نتائجه.' : 'No authorized branch is currently available for report results.')
                : (isAr ? 'اختر التقرير والفترة لعرض النتائج أو تصديرها إلى Excel حسب صلاحياتك.' : 'Select a report and date range to view results or export to Excel according to your permissions.')}
          </p>}
        </main>
        </div>
      </div>

    </section>
  );
}
