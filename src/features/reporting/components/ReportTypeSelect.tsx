import { REPORT_CATEGORIES, type ReportDefinition, type ReportCategory } from '../reportRegistry';

import type { FINANCIAL_REPORTS, SPECIAL_REPORTS, ReportSelection } from '../reportSelection';

/** Native select keeps selection, keyboard navigation and the OS mobile picker accessible. */
export function ReportTypeSelect({ isAr, value, operational, financial, special = [], onPick, heading = false }: {
  isAr: boolean;
  value: string;
  operational: readonly ReportDefinition[];
  financial: readonly (typeof FINANCIAL_REPORTS)[number][];
  special?: readonly (typeof SPECIAL_REPORTS)[number][];
  onPick: (report: ReportSelection | null) => void;
  heading?: boolean;
}) {
  const categories = (Object.entries(REPORT_CATEGORIES) as Array<[ReportCategory, typeof REPORT_CATEGORIES[ReportCategory]]>)
    .sort((a, b) => a[1].order - b[1].order);
  const available = value === 'overview' || operational.some(r => value === r.key) || financial.some(r => value === `financial:${r.key}`) || special.some(r => value === `special:${r.key}`);
  const selectedOperational = operational.find(r => r.key === value);
  const selectedFinancial = financial.find(r => `financial:${r.key}` === value);
  const selectedSpecial = special.find(r => `special:${r.key}` === value);
  const selectedLabel = !available ? (isAr ? 'تقرير غير متاح' : 'Unavailable report')
    : selectedOperational ? (isAr ? selectedOperational.title : selectedOperational.titleEn)
    : selectedFinancial ? (isAr ? selectedFinancial.ar : selectedFinancial.en)
    : selectedSpecial ? (isAr ? selectedSpecial.ar : selectedSpecial.en)
    : (isAr ? 'اختر تقريرًا' : 'Choose report');
  return <label className={heading ? "report-type-picker report-title-picker" : "report-type-picker shrink-0 min-w-0"}>
    <span className="sr-only">{isAr ? 'اختر التقرير' : 'Select report'}</span>
    <select data-testid="reports-single-type-select" title={selectedLabel} value={available ? value : 'unavailable'}
      className={heading ? "report-title-select" : "h-10 w-full rounded-lg border border-ui-border-strong bg-ui-surface px-2.5 text-sm font-bold text-ui-text focus-visible:ring-2 focus-visible:ring-ui-ring"}
      onChange={event => {
        const choice = event.target.value;
        if (choice === 'overview') { onPick(null); return; }
        const item = operational.find(r => r.key === choice);
        const fin = financial.find(r => `financial:${r.key}` === choice);
        const extra = special.find(r => `special:${r.key}` === choice);
        if (item) onPick({ type: item.key });
        else if (fin) onPick({ section: 'financial', view: fin.key });
        else if (extra) onPick({ section: 'special', view: extra.key });
      }}>
      <option value="overview">{isAr ? 'اختر تقريرًا آخر' : 'Choose another report'}</option>
      {!available && <option value="unavailable" disabled>{isAr ? 'تقرير غير متاح' : 'Unavailable report'}</option>}
      {categories.map(([key, category]) => {
        const reports = operational.filter(report => report.category === key);
        return reports.length ? <optgroup key={key} label={isAr ? category.title : category.titleEn}>
          {reports.map(report => <option key={report.key} value={report.key}>{isAr ? report.title : report.titleEn}</option>)}
        </optgroup> : null;
      })}
      {special.length > 0 && <optgroup label={isAr ? 'تقارير متخصصة' : 'Specialized reports'}>
        {special.map(report => <option key={report.key} value={`special:${report.key}`}>{isAr ? report.ar : report.en}</option>)}
      </optgroup>}
      {financial.length > 0 && <optgroup label={isAr ? 'القوائم المالية' : 'Financial statements'}>
        {financial.map(report => <option key={report.key} value={`financial:${report.key}`}>{isAr ? report.ar : report.en}</option>)}
      </optgroup>}
    </select>
  </label>;
}
