import { useEffect, useRef, useState } from 'react';
import { reporting } from '@/api';
import type { ClosedDayDetailKind, ClosedDayDetailPage, PeriodCloseEvidenceRow } from '@/api/domains/reporting';
import { useLanguage } from '@/context/LanguageContext';
import { formatFinancialCurrency } from '@/lib/format';
import type { MonthReviewPeriod } from '../monthCloseReview';

export function isPeriodCloseEvidence(
  data: unknown, period: Pick<MonthReviewPeriod, 'from' | 'to'>,
): data is PeriodCloseEvidenceRow[] {
  if (!Array.isArray(data)) return false;
  const dates = new Set<string>();
  return data.every((row: Partial<PeriodCloseEvidenceRow> | null) => {
    if (!row || typeof row.business_date !== 'string'
      || !/^\d{4}-\d{2}-\d{2}$/.test(row.business_date)
      || !Number.isFinite(Date.parse(`${row.business_date}T00:00:00Z`))
      || new Date(`${row.business_date}T00:00:00Z`).toISOString().slice(0,10) !== row.business_date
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

export const detailKinds = [
  { value: 'sale_item', ar: 'أصناف الفواتير', en: 'Invoice items', fields: ['invoice_number','product_name','warehouse_name','quantity','total'] },
  { value: 'stock_movement', ar: 'حركات المخزون', en: 'Stock movements', fields: ['reference_number','product_name','warehouse_name','quantity','total_cost'] },
  { value: 'journal_line', ar: 'القيود المحاسبية', en: 'Journal lines', fields: ['entry_number','account_code','account_name','debit','credit'] },
] as const;
const fieldLabels: Record<string, [string,string]> = {
  invoice_number:['الفاتورة','Invoice'], product_name:['الصنف','Item'], warehouse_name:['المخزن','Warehouse'],
  quantity:['الكمية','Quantity'], total:['الإجمالي','Total'], reference_number:['المرجع','Reference'],
  total_cost:['التكلفة','Cost'], entry_number:['القيد','Entry'], account_code:['كود الحساب','Account code'],
  account_name:['الحساب','Account'], debit:['مدين','Debit'], credit:['دائن','Credit'],
};

export function ClosedDayDetail({ branchId, day, kind, ar }: { branchId: string; day: string; kind: ClosedDayDetailKind; ar: boolean }) {
  const [page, setPage] = useState<ClosedDayDetailPage | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const request = useRef(0);
  const pending = useRef(false);
  useEffect(() => () => { request.current++; pending.current=false; }, [branchId,day,kind]);
  const fields = detailKinds.find(x => x.value === kind)!.fields;
  const label = (field: string) => fieldLabels[field][ar ? 0 : 1];
  async function load(cursor: string | null) {
    if (pending.current) return;
    pending.current=true;
    const generation=++request.current;
    setBusy(true);
    setFailed(false);
    try {
      const result = await reporting.getClosedDayDetail({p_branch_id:branchId,p_business_date:day,p_kind:kind,p_after:cursor});
      const next = result.data;
      if (result.error || !next || !['recorded','historical_detail_unavailable','day_not_closed'].includes(next.status)
        || (next.status === 'recorded' && (typeof next.captured_at !== 'string' || !Number.isFinite(Date.parse(next.captured_at))
          || !Array.isArray(next.rows) || next.rows.length > 20
          || !next.rows.every(row => !!row && typeof row.source_id === 'string' && !!row.evidence && typeof row.evidence === 'object')
          || !(next.next_cursor === null || typeof next.next_cursor === 'string')))) throw new Error('DETAIL_UNAVAILABLE');
      if (request.current!==generation) return;
      setPage(next);
    } catch { if(request.current===generation)setFailed(true); }
    finally { if(request.current===generation){ pending.current=false; setBusy(false); } }
  }
  function value(field: string, row: Record<string, unknown>) {
    const sourceField = field === 'product_name' && row.product_name == null ? 'raw_material_name' : field;
    const v = row[sourceField];
    if (typeof v !== 'string' && typeof v !== 'number') return '—';
    const source = row[`${sourceField}_source`];
    if (source !== 'posting' && source !== 'capture') return v;
    return <>{v}<span className="block text-xs text-ui-muted">{source === 'posting'
      ? (ar ? 'وقت تسجيل الحركة' : 'At posting')
      : (ar ? 'وقت حفظ اللقطة' : 'At capture')}</span></>;
  }
  return <div className="space-y-2">
    <button type="button" disabled={busy} onClick={() => void load(null)}
      className="rounded-lg border border-ui-border px-3 py-2 text-sm disabled:opacity-50">
      {busy ? (ar ? 'جارٍ التحميل…' : 'Loading…') : (ar ? 'عرض التفاصيل المحفوظة' : 'Load saved details')}
    </button>
    {failed && <p role="alert">{ar ? 'تعذّر تحميل التفاصيل المحفوظة. حاول مرة أخرى.' : 'Could not load the saved details. Try again.'}</p>}
    {page?.status === 'historical_detail_unavailable' && <p role="status">{ar ? 'لم تُسجّل تفاصيل هذا الإقفال. لن تُعاد من بيانات اليوم.' : 'Details were not recorded for this close. Current data will not be used to reconstruct them.'}</p>}
    {page?.status === 'day_not_closed' && <p role="status">{ar ? 'اليوم غير مقفل.' : 'This day is not closed.'}</p>}
    {page?.status === 'recorded' && <p className="text-sm">
      {ar ? 'حُفظت التفاصيل في: ' : 'Details captured: '}
      {new Intl.DateTimeFormat(ar ? 'ar' : 'en', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Cairo' }).format(new Date(page.captured_at))}
    </p>}
    {page?.status === 'recorded' && (page.rows.length === 0
      ? <p role="status">{ar ? 'لا توجد حركات من هذا النوع في اللقطة.' : 'No entries of this type in the snapshot.'}</p>
      : <div className="overflow-x-auto">
        <table className="w-full text-sm"><thead><tr>{fields.map(field => <th key={field} scope="col" className="p-2 text-start">{label(field)}</th>)}</tr></thead>
          <tbody>{page.rows.map(row => <tr key={row.source_id} className="border-b border-ui-border">{fields.map(field => <td key={field} className="p-2">{value(field,row.evidence)}</td>)}</tr>)}</tbody></table>
        {page.next_cursor && <button type="button" disabled={busy} onClick={() => void load(page.next_cursor)} className="p-2 text-sm underline">{ar ? 'الصفحة التالية' : 'Next page'}</button>}
      </div>)}
  </div>;
}

export function RecordedPeriodCloseEvidence({ branchId, period, currency }: { branchId: string; period: MonthReviewPeriod; currency: string }) {
  const { lang } = useLanguage();
  const ar = lang === 'ar';
  const [rows, setRows] = useState<PeriodCloseEvidenceRow[] | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [detailDay, setDetailDay] = useState('');
  const [detailKind, setDetailKind] = useState<ClosedDayDetailKind>('sale_item');
  const snapshotCount = rows?.filter(row => row.snapshot_available).length ?? 0;
  const calendarDays = 1 + Number(period.to.slice(-2)) - Number(period.from.slice(-2));
  const closeTime = new Intl.DateTimeFormat(lang, { timeZone: 'Africa/Cairo', dateStyle: 'short', timeStyle: 'short' });

  async function load() {
    setPending(true);
    setError(false);
    setRows(null);
    setDetailDay('');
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
      {rows.length > 0 && <section aria-label={ar ? 'تفاصيل اليوم المحفوظة' : 'Saved day details'} className="space-y-2 rounded-lg border border-ui-border p-3">
        <div className="flex flex-wrap gap-3">
          <label className="space-x-2 text-sm">{ar ? 'يوم التفاصيل' : 'Detail day'}
            <select value={detailDay} onChange={event => setDetailDay(event.target.value)} className="rounded border border-ui-border bg-ui-surface p-1">
              <option value="">{ar ? 'اختر يومًا مقفلًا' : 'Choose a closed day'}</option>
              {rows.map(row => <option key={row.business_date} value={row.business_date}>{row.business_date}</option>)}
            </select>
          </label>
          <label className="space-x-2 text-sm">{ar ? 'نوع التفاصيل' : 'Detail type'}
            <select value={detailKind} onChange={event => {
              const selected = detailKinds.find(kind => kind.value === event.target.value);
              if (selected) setDetailKind(selected.value);
            }} className="rounded border border-ui-border bg-ui-surface p-1">
              {detailKinds.map(kind => <option key={kind.value} value={kind.value}>{ar ? kind.ar : kind.en}</option>)}
            </select>
          </label>
        </div>
        {detailDay && <ClosedDayDetail key={branchId + detailDay + detailKind} branchId={branchId} day={detailDay} kind={detailKind} ar={ar} />}
      </section>}
    </>}
  </section>;
}
