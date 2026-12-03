import { useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useCan, type Permission } from '@/lib/permissions';
import { useHistoryAccess } from '@/lib/useHistoryAccess';
import { useLanguage } from '@/context/LanguageContext';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { businessReportAllowed } from '@/core/organizations/businessRuntime';
import { businessDateISO } from '@/lib/businessTime';
import { REPORT_REGISTRY } from '../reportRegistry';
import { ReportsPage } from './ReportsPage';
import { monthReviewPeriod } from '../monthCloseReview';
import { useAuth } from '@/context/AuthContext';
import { useBranchScope } from '@/lib/branchScope';
import { useSettings } from '@/context/SettingsContext';
import { RecordedPeriodCloseEvidence } from '../components/RecordedPeriodCloseEvidence';
import { RecordedRawConsumptionPage } from './RecordedRawConsumptionPage';
import { PERIOD_REVIEW_DOCUMENT_REPORTS } from '../periodReviewDocuments';

export function PeriodCloseDocumentsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const can = useCan();
  const history = useHistoryAccess();
  const { runtime } = useOrganizationModules();
  const { user } = useAuth();
  const { branches, selectedBranchIds } = useBranchScope();
  const { effectiveSettings } = useSettings();
  const branchId = selectedBranchIds.length === 1 ? selectedBranchIds[0] : null;
  const branchName = branches.find(branch => branch.id === branchId)?.name;
  const currency = branchId ? effectiveSettings(branchId)?.currency || 'EGP' : null;
  const month = params.get('month') ?? businessDateISO().slice(0, 7);
  const period = useMemo(() => {
    try { return monthReviewPeriod(month); } catch { return null; }
  }, [month]);
  const monthAllowed = !!period && history.unlimited;
  const evidenceAllowed = can('reports.financial') && businessReportAllowed(runtime, 'daily_closing_range', 'financial');
  const recordedAllowed = can('reports.costing') && businessReportAllowed(runtime, 'raw_material_consumption', 'inventory');
  const scope = JSON.stringify([user?.id, user?.role, branchId, month]);

  const permitted = PERIOD_REVIEW_DOCUMENT_REPORTS.filter(item => {
    const report = REPORT_REGISTRY.find(candidate => candidate.key === item.key);
    return !!report && report.permissions.every(permission => can(permission as Permission))
      && businessReportAllowed(runtime, report.key, report.category);
  });
  const tabs = [
    ...(evidenceAllowed ? [{ key: 'recorded_closes', ar: 'الإقفالات المسجلة', en: 'Recorded closes' }] : []),
    ...permitted,
    ...(recordedAllowed ? [{ key: 'recorded_consumption', ar: 'صافي استهلاك الخامات المسجل', en: 'Recorded net raw consumption' }] : []),
  ];
  const selected = tabs.find(item => item.key === params.get('type')) ?? tabs[0];
  const document = permitted.find(item => item.key === selected?.key);

  const changeReport = (type: string) => {
    const next = new URLSearchParams(params);
    next.set('type', type);
    next.set('month', month);
    setParams(next);
  };

  return <section className="min-w-0 space-y-4" dir={ar ? 'rtl' : 'ltr'} data-testid="period-close-documents">
    <header className="rounded-xl border border-ui-border bg-ui-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-bold">{ar ? 'أدلة إقفال الفترة' : 'Period close evidence'}</h1>
        <button type="button" onClick={() => navigate(`/reports/month-review?month=${encodeURIComponent(month)}`)}
          className="rounded-lg border border-ui-border px-3 py-2 text-sm">
          {ar ? 'العودة لمراجعة الشهر' : 'Back to month review'}
        </button>
      </div>
    </header>

    <div className="flex flex-wrap items-end gap-3 rounded-xl border border-ui-border bg-ui-surface p-3">
      <label className="text-xs font-semibold">{ar ? 'الشهر' : 'Month'}
        <input type="month" lang="en-GB-u-ca-gregory" dir="ltr" value={month}
          onChange={event => { const next = new URLSearchParams(params); next.set('month', event.target.value); setParams(next); }}
          className="mt-1 block rounded-lg border border-ui-border bg-ui-page p-2" />
      </label>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
        {branchName && <div><dt className="text-xs text-ui-muted">{ar ? 'الفرع' : 'Branch'}</dt><dd className="font-semibold">{branchName}</dd></div>}
        {period && <div><dt className="text-xs text-ui-muted">{ar ? 'الفترة' : 'Period'}</dt><dd className="font-semibold tabular-nums" dir="ltr">{period.from} — {period.to}</dd></div>}
        {currency && <div><dt className="text-xs text-ui-muted">{ar ? 'العملة' : 'Currency'}</dt><dd className="font-semibold">{currency}</dd></div>}
      </dl>
    </div>
    {!monthAllowed ? (
      <p role="alert" className="rounded-xl border border-ui-warning/30 bg-ui-warning-soft p-3 text-sm">
        {ar ? 'هذا الشهر خارج نطاق التاريخ المسموح أو غير صالح. لن تُعرض بيانات جزئية باعتبارها شهرًا كاملًا.'
          : 'This month is invalid or outside permitted history. Partial data will not be shown as a complete month.'}
      </p>
    ) : !branchId ? (
      <p role="status" className="rounded-xl border border-ui-border p-3 text-sm">
        {ar ? 'اختر فرعًا واحدًا لمراجعة أدلة الفترة.' : 'Select one branch to review period evidence.'}
      </p>
    ) : !selected ? (
      <p role="alert" className="rounded-xl border border-ui-border p-3 text-sm">
        {ar ? 'لا تتوفر مستندات مراجعة بصلاحياتك الحالية.' : 'No document reports are available with your current permissions.'}
      </p>
    ) : <>
      <nav aria-label={ar ? 'أنواع مستندات المراجعة' : 'Review document types'}
        className="flex flex-wrap gap-2 rounded-xl border border-ui-border bg-ui-surface p-3">
        {tabs.map(item => <button type="button" key={item.key} onClick={() => changeReport(item.key)}
          aria-current={selected.key === item.key ? 'page' : undefined}
          className={`rounded-lg border px-3 py-2 text-xs font-bold ${selected.key === item.key
            ? 'border-ui-primary bg-ui-primary text-ui-primary-fg' : 'border-ui-border text-ui-text'}`}>
          {ar ? item.ar : item.en}
        </button>)}
      </nav>
      {selected.key === 'recorded_closes' && <RecordedPeriodCloseEvidence key={scope} branchId={branchId} period={period!} currency={currency!} />}
      {selected.key === 'recorded_consumption' && <RecordedRawConsumptionPage key={scope} evidence={{ branchId, period: period! }} />}
      {document && <ReportsPage key={scope + document.key} controlledReportType={document.key}
        controlledFrom={period!.from} controlledTo={period!.to} standalone lockDateRange />}
    </>}
  </section>;
}
