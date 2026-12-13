import { PageHeader } from '@/components/PageHeader';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLanguage } from '@/context/LanguageContext';
import { useCan, type Permission } from '@/lib/permissions';
import { useOrganizationModules } from '@/core/modules/OrganizationModulesContext';
import { businessReportAllowed } from '@/core/organizations/businessRuntime';
import { REPORT_REGISTRY } from '../reportRegistry';
import { ReportsPage } from './ReportsPage';
import { RecordedRawConsumptionPage } from './RecordedRawConsumptionPage';
import {
  CONSUMPTION_REPORT_LABELS, CONSUMPTION_REPORT_TYPES, isConsumptionReportType,
  type ConsumptionReportType,
} from '../consumptionWorkspace';

/**
 * A real consumption workspace using Premier's existing branch-scoped,
 * permission-checked report loaders. No separate costing calculations.
 */
export function ConsumptionReportPage() {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const can = useCan();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { runtime } = useOrganizationModules();

  const permitted = CONSUMPTION_REPORT_TYPES.filter(type => {
    const report = REPORT_REGISTRY.find(item => item.key === type);
    return !!report
      && report.permissions.every(permission => can(permission as Permission))
      && businessReportAllowed(runtime, report.key, report.category);
  });
  const recordedType='recorded_raw_consumption';
  const recordedAllowed=can('reports.view') && can('reports.costing')
    && businessReportAllowed(runtime,'raw_material_consumption','inventory');
  const recordedOptions = [
    { key: recordedType, mode: 'raw', label: ar ? 'صافي استهلاك الخامات المسجل' : 'Recorded net raw consumption' },
    { key: 'recorded_product_consumption', mode: 'product', label: ar ? 'استهلاك الخامات المسجّل حسب المنتج' : 'Recorded raw consumption by product' },
    { key: 'recorded_unit_consumption', mode: 'unit', label: ar ? 'استهلاك الوحدات المصنّعة المسجّل' : 'Recorded manufactured-unit consumption' },
  ] as const;
  const requested = params.get('type');
  const recorded = recordedAllowed ? recordedOptions.find(option => option.key===requested) : undefined;
  const selected: ConsumptionReportType | null =
    isConsumptionReportType(requested) && permitted.includes(requested)
      ? requested : permitted[0] ?? null;

  const selectReport = (type: ConsumptionReportType) => {
    if (!permitted.includes(type)) return;
    const next = new URLSearchParams(params);
    next.set('type', type);
    setParams(next);
  };
  const label = (type: ConsumptionReportType) => {
    const item = CONSUMPTION_REPORT_LABELS[type];
    return ar ? item.ar : item.en;
  };

  return (
    <section className="min-w-0 space-y-3" dir={ar ? 'rtl' : 'ltr'} data-testid="consumption-report-workspace">
      <PageHeader title={ar ? 'تقارير الاستهلاك' : 'Consumption reports'} actions={<>
        <button type="button" onClick={() => navigate('/reports')}
          className="rounded-lg border border-ui-border px-3 py-2 text-xs font-bold text-ui-text">
          {ar ? 'العودة إلى التقارير' : 'Back to reports'}
        </button>
        {(selected || recordedAllowed) && <label className="grid w-full gap-1 text-xs font-semibold text-ui-text">
          {ar ? 'نوع تقرير الاستهلاك' : 'Consumption report type'}
          <select value={recorded ? recorded.key : selected ?? ''} onChange={event => {
            const type = event.target.value;
            if (isConsumptionReportType(type)) selectReport(type);
            else if (recordedAllowed && recordedOptions.some(option => option.key===type)) {
              const next = new URLSearchParams(params);
              next.set('type', type);
              setParams(next);
            }
          }} className="min-h-10 rounded-lg border border-ui-border bg-ui-surface px-2">
            {!selected && !recorded && <option value="" disabled>{ar ? 'اختر التقرير' : 'Choose report'}</option>}
            {permitted.map(type => <option key={type} value={type}>{label(type)}</option>)}
            {recordedAllowed && recordedOptions.map(option=><option key={option.key} value={option.key}>{option.label}</option>)}
          </select>
        </label>}
      </>} />
      {!selected && !recordedAllowed ? (
        <p role="alert" className="rounded-xl border border-ui-border bg-ui-surface p-4 text-sm text-ui-muted">
          {ar ? 'لا توجد تقارير استهلاك متاحة لصلاحياتك ونوع نشاط المؤسسة.' : 'No consumption reports are available for your role and business type.'}
        </p>
      ) : (
        <>
          {recorded ? <RecordedRawConsumptionPage key={recorded.key+'|'+params.get('from')+'|'+params.get('to')} mode={recorded.mode} initialFrom={params.get('from')} initialTo={params.get('to')} autoRun={params.get('autorun')==='1'} /> : selected && <>
          <p role="note" className="rounded-xl border border-ui-border bg-ui-page-alt px-3 py-2 text-xs text-ui-muted">
            {ar ? CONSUMPTION_REPORT_LABELS[selected].noteAr : CONSUMPTION_REPORT_LABELS[selected].noteEn}
          </p>
          <ReportsPage key={selected} controlledReportType={selected} standalone />
          </>}
        </>
      )}
    </section>
  );
}
