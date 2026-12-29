import { ArrowRight, CalendarRange } from 'lucide-react';
import { useCallback, useState } from 'react';
import { PageHeader } from '@/components/PageHeader';
import { Modal } from '@/components/Modal';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ReportsPage } from './ReportsPage';
import { FinancialReportsPage } from '@/features/accounting/pages/FinancialReportsPage';
import { useCan, type Permission } from '@/lib/permissions';
import { REPORT_REGISTRY } from '../reportRegistry';
import type { ReportType } from '../reportFilters';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { businessReportAllowed, businessFinancialViewAllowed } from '@/core/organizations/businessRuntime';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useLanguage } from '@/context/LanguageContext';
import { businessDateISO, addIsoDays } from '@/lib/businessTime';
import { comparisonPeriod } from '../reportComparison';
import { ReportTypeSelect } from '../components/ReportTypeSelect';
import { FINANCIAL_REPORTS, type ReportSelection, type SpecialReport } from '../reportSelection';
import '../components/odooReportWorkspace.css';
import { WorkspaceControls } from '@/components/WorkspaceToolbar';
import { RecordedRawConsumptionPage } from './RecordedRawConsumptionPage';
import { OrderHoursPage } from './OrderHoursPage';

export function ReportFullPage({ embedded = false, allowedSpecial, onPeriodChange }: { embedded?: boolean; allowedSpecial?: SpecialReport; onPeriodChange?: (range: { from: string; to: string }) => void } = {}) {
  const [compareOpen, setCompareOpen] = useState(false);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const can = useCan();
  const { runtime } = useOrganizationModules();
  const history = useHistoryAccess();
  const { lang } = useLanguage();
  const isAr = lang === 'ar';
  const type = params.get('type');
  const financialView = params.get('view');
  const isFinancial = params.get('section') === 'financial';
  const from = params.get('from') || addIsoDays(businessDateISO(), -6);
  const to = params.get('to') || businessDateISO();
  const allowedDates = history.clampRange(from, to);
  const routePeriodKey = `${type ?? ''}:${financialView ?? ''}:${from}:${to}`;
  const [appliedPeriod, setAppliedPeriod] = useState<{ key: string; from: string; to: string } | null>(null);
  const rememberPeriod = useCallback((range: { from: string; to: string }) => {
    onPeriodChange?.(range);
    setAppliedPeriod(previous => previous?.key === routePeriodKey && previous.from === range.from && previous.to === range.to
      ? previous : { key: routePeriodKey, ...range });
  }, [routePeriodKey, onPeriodChange]);
  const currentPeriod = appliedPeriod?.key === routePeriodKey ? { from: appliedPeriod.from, to: appliedPeriod.to } : allowedDates;
  const allowedReport = REPORT_REGISTRY.find((item) =>
    item.key === type && item.permissions.every((permission) => can(permission as Permission))
    && businessReportAllowed(runtime, item.key, item.category)
  );
  const permittedOperational = REPORT_REGISTRY.filter(item => item.permissions.every(permission => can(permission as Permission))
    && businessReportAllowed(runtime, item.key, item.category));
  const permittedFinancial = can('reports.financial') ? FINANCIAL_REPORTS.filter(item => businessFinancialViewAllowed(runtime, item.key)) : [];
  const financialAllowed = isFinancial && permittedFinancial.some(item => item.key === financialView);
  const specialAllowed = params.get('section') === 'special' && allowedSpecial === financialView ? allowedSpecial : undefined;
  const validDates = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to)
    && !Number.isNaN(Date.parse(`${from}T12:00:00Z`)) && !Number.isNaN(Date.parse(`${to}T12:00:00Z`))
    && from <= to && allowedDates.from === from && allowedDates.to === to;

  const comparisonOptions = (['previous', 'year'] as const).map((mode) => {
    try {
      const period = comparisonPeriod(currentPeriod, mode);
      const clamped = history.clampRange(period.from, period.to);
      return { mode, period, allowed: validDates && clamped.from === period.from && clamped.to === period.to };
    } catch {
      return { mode, period: null, allowed: false };
    }
  });

  const openComparison = (period: { from: string; to: string }) => {
    setCompareOpen(false);
    const next = new URLSearchParams(params);
    next.set('from', period.from);
    next.set('to', period.to);
    navigate(`${embedded ? pathname : '/reports/view'}?${next.toString()}`);
  };

  const pickReport = (selection: ReportSelection | null) => {
    const dates = { from: currentPeriod.from, to: currentPeriod.to };
    navigate(selection ? `/reports/view?${new URLSearchParams({ ...selection, ...dates })}` : `/reports?${new URLSearchParams(dates)}`);
  };

  return (
    <section className="min-w-0 space-y-3" dir={isAr ? 'rtl' : 'ltr'} data-testid="report-full-page">
      {!embedded && <PageHeader
        title={<ReportTypeSelect heading isAr={isAr} value={isFinancial ? `financial:${financialView}` : type || 'unavailable'}
          operational={permittedOperational} financial={permittedFinancial} onPick={pickReport} />}
        primaryAction={<div className="flex min-w-0 flex-nowrap items-center gap-1.5" data-testid="report-picker-row">
          <button type="button" onClick={() => navigate(validDates ? `/reports?${new URLSearchParams({ from, to })}` : '/reports')}
            data-testid="report-back-to-center"
            aria-label={isAr ? 'العودة إلى التقارير' : 'Back to reports'}
            className="inline-flex h-9 items-center gap-1.5 rounded-md border border-ui-border bg-ui-page-alt px-2.5 text-xs font-bold text-ui-text transition hover:border-ui-border-strong hover:bg-ui-surface sm:h-10 sm:px-3.5">
            <ArrowRight className={`h-3.5 w-3.5 ${isAr ? '' : 'rotate-180'}`} aria-hidden="true" />
            <span className="hidden min-[460px]:inline">{isAr ? 'التقارير' : 'Reports'}</span>
          </button>
        </div>}
        actions={<div data-testid="report-full-actions" data-report-page-tools="true" className="flex shrink-0 items-center gap-1.5">
          {validDates && (allowedReport || financialAllowed) && (
            <button type="button" aria-haspopup="dialog" aria-expanded={compareOpen} data-testid="report-period-comparison"
              aria-label={isAr ? 'مقارنة الفترة' : 'Compare period'}
              onClick={() => setCompareOpen(true)}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-ui-border bg-ui-surface px-2.5 text-xs font-semibold text-ui-text">
              <CalendarRange className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">{isAr ? 'مقارنة الفترة' : 'Compare period'}</span>
            </button>
          )}
        </div>}
      />}
      {embedded && validDates && (allowedReport || financialAllowed) && <WorkspaceControls><button type="button" aria-haspopup="dialog" aria-expanded={compareOpen} data-testid="report-period-comparison" aria-label={isAr ? 'مقارنة الفترة' : 'Compare period'} onClick={() => setCompareOpen(true)}
        className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-ui-border bg-ui-surface px-2.5 text-xs font-semibold text-ui-text"><CalendarRange className="h-4 w-4 shrink-0" aria-hidden="true" /><span className="hidden sm:inline">{isAr ? 'مقارنة الفترة' : 'Compare period'}</span></button></WorkspaceControls>}
      <Modal open={compareOpen} onClose={() => setCompareOpen(false)} title={isAr ? 'مقارنة الفترة' : 'Compare period'} manageFocus>
        <div className="grid gap-1" dir={isAr ? 'rtl' : 'ltr'}>
          {comparisonOptions.map(({ mode, period, allowed }) => (
            <button key={mode} type="button"
              disabled={!allowed || !period}
              onClick={() => { if (allowed && period) openComparison(period); }}
              className="rounded-lg px-3 py-2 text-start text-xs font-semibold text-ui-text hover:bg-ui-page-alt disabled:cursor-not-allowed disabled:opacity-40">
              {mode === 'previous'
                ? (isAr ? 'الفترة السابقة' : 'Previous period')
                : (isAr ? 'نفس الفترة العام الماضي' : 'Same period last year')}
              {period && <span className="block text-start text-ui-muted" dir="ltr">{period.from} — {period.to}</span>}
            </button>
          ))}
        </div>
      </Modal>
      {!validDates ? (
        <p role="alert" className="rounded-xl border border-ui-danger/30 bg-ui-danger-soft p-5 text-sm text-ui-danger">
          {isAr ? 'الفترة المحددة غير صحيحة أو خارج نطاق الوصول المسموح.' : 'Invalid dates or history outside your allowed access.'}
        </p>
      ) : specialAllowed === 'peak_hours' ? (
        <OrderHoursPage key={routePeriodKey} embedded />
      ) : specialAllowed ? (
        <RecordedRawConsumptionPage key={routePeriodKey} mode={specialAllowed === 'recorded_product_consumption' ? 'product' : specialAllowed === 'recorded_unit_consumption' ? 'unit' : 'raw'} initialFrom={from} initialTo={to} autoRun onAppliedPeriodChange={rememberPeriod} />
      ) : financialAllowed ? (
        <FinancialReportsPage hideViewPicker compactFilters key={routePeriodKey} onAppliedPeriodChange={rememberPeriod} />
      ) : !isFinancial && params.get('section') !== 'special' && allowedReport ? (
        <ReportsPage key={allowedReport.key} controlledReportType={allowedReport.key as ReportType}
          controlledFrom={from} controlledTo={to} onAppliedPeriodChange={rememberPeriod} standalone />
      ) : (
        <p role="alert" className="rounded-xl border border-ui-border bg-ui-surface p-5 text-sm text-ui-muted">
          {isAr ? 'التقرير غير متاح لهذه الصلاحيات أو نوع النشاط.' : 'Report unavailable for your permissions or business type.'}
        </p>
      )}
    </section>
  );
}
