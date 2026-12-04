import { useState } from 'react';
import { reporting } from '@/api';
import type { PeriodCloseEvidenceRow } from '@/api/domains/reporting';
import { useLanguage } from '@/context/LanguageContext';
import { formatFinancialCurrency } from '@/lib/format';
import type { MonthReviewPeriod } from '../monthCloseReview';

function isPeriodCloseEvidence(
  data: unknown, period: MonthReviewPeriod,
): data is PeriodCloseEvidenceRow[] {
  if (!Array.isArray(data)) return false;
  const dates = new Set<string>();
  return data.every((row: Partial<PeriodCloseEvidenceRow> | null) => {
    if (!row || typeof row.business_date !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(row.business_date)
      || row.business_date < period.from || row.business_date > period.to
      || dates.has(row.business_date)
      || typeof row.closed_at !== 'string' || !Number.isFinite(Date.parse(row.closed_at))) return false;

    dates.add(row.business_date);
    if (row.snapshot_available === true) {
      return typeof row.net_sales === 'number' && Number.isFinite(row.net_sales);
    }
    return row.snapshot_available === false && row.net_sales === null;
  });
}

export function RecordedPeriodCloseEvidence({ branchId, period, currency }: { branchId: string; period: MonthReviewPeriod; currency: string }) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const [rows, setRows] = useState<PeriodCloseEvidenceRow[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const snapshotCount = rows?.filter(row => row.snapshot_available).length ?? 0;
  const calendarDays = 1 + Number(period.to.slice(-2)) - Number(period.from.slice(-2));
  const closeTime = new Intl.DateTimeFormat(lang, { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });

  async function load() {
    setPending(true);
    setError(false);
    setRows(null);
    try {
      const response = await reporting.getPeriodCloseRecordedEvidence({
        p_branch_id: branchId, p_from_date: period.from, p_to_date: period.to,
      });
      if (response.error || !isPeriodCloseEvidence(response.data, period)) throw new Error('PERIOD_EVIDENCE_UNAVAILABLE');
      setRows(response.data);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return <section className="space-y-3 rounded-xl border border-ui-border bg-ui-surface p-4">
    <p className="text-sm text-ui-muted">
      {ar ? 'تعرض هذه الصفحة أدلة إقفال الأيام المحفوظة للفرع المختار. راجع المستندات وصافي الاستهلاك من التبويبات للفترة نفسها.'
        : 'Review the selected branch’s saved daily closes. Use the tabs for documents and recorded consumption for the same month.'}
    </p>
    <button type="button" disabled={pending} onClick={() => void load()}
      className="rounded-lg border border-ui-border px-3 py-2 text-sm font-semibold disabled:opacity-50">
      {pending ? (ar ? 'جارٍ تحميل الأدلة…' : 'Loading evidence…') : (ar ? 'عرض أدلة الإقفال' : 'Load close evidence')}
    </button>
    {error && <p role="alert" className="text-ui-danger">{ar ? 'تعذر تحميل أدلة الإقفال.' : 'Could not load close evidence.'}</p>}
    {rows && <>
      <dl className="flex flex-wrap gap-4 text-sm">
        <div><dt>{ar ? 'أيام بلقطة إقفال' : 'Days with a close snapshot'}</dt><dd className="font-bold">{snapshotCount}</dd></div>
        <div><dt>{ar ? 'أيام مقفلة ببيانات ناقصة' : 'Closed days with missing snapshot data'}</dt><dd className="font-bold">{rows.length - snapshotCount}</dd></div>
        <div><dt>{ar ? 'تواريخ بلا إقفال مسجل' : 'Dates without a recorded close'}</dt><dd className="font-bold">{calendarDays - rows.length}</dd></div>
      </dl>
      {rows.length === 0 ? <p role="status">{ar ? 'لا يوجد إقفال مسجل لهذا الشهر.' : 'No closes were recorded for this month.'}</p> :
        <div className="max-h-[65vh] overflow-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 z-10 bg-ui-page-alt"><tr className="border-b border-ui-border">
              <th scope="col" className="p-2 text-start">{ar ? 'يوم العمل' : 'Business day'}</th>
              <th scope="col" className="p-2 text-start">{ar ? 'وقت الإقفال' : 'Closed at'}</th>
              <th scope="col" className="p-2 text-start">{ar ? 'صافي المبيعات عند الإقفال' : 'Net sales at close'}</th>
            </tr></thead>
            <tbody>{rows.map(row => <tr key={row.business_date} className="border-b border-ui-border">
              <th scope="row" className="p-2 text-start">{row.business_date}</th>
              <td className="p-2">{closeTime.format(new Date(row.closed_at))}</td>
              <td className="p-2 tabular-nums">{row.net_sales === null ? (ar ? 'غير متاح' : 'Unavailable') : formatFinancialCurrency(row.net_sales, currency, lang)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
    </>}
  </section>;
}
