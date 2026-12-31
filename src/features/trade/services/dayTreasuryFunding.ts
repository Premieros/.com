import { supabase } from '@/api';
import { escapeHtml, formatDateTime } from '@/lib/format';
import type { Language } from '@/lib/types';

export type DayTreasuryFunding = { status: 'available'; rows: Array<{ reference: string; recordedAt: string; amount: string }> } | { status: 'unavailable' | 'history-limited' | 'truncated' };
type DayWindow = { branchId: string; windowStart: string; windowEnd: string };

/** Separate current recorded treasury evidence, not a closing figure or a
 * reconstructed snapshot. Call only from an existing authorized report view. */
export async function fetchDayTreasuryFunding(report: DayWindow, scope: { current: () => boolean; historyMinIso?: string | null }): Promise<DayTreasuryFunding> {
  const zoned = (value: string) => /^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
  const from = Date.parse(report.windowStart), to = Date.parse(report.windowEnd);
  if (!report.branchId || !zoned(report.windowStart) || !zoned(report.windowEnd) || from >= to || !scope.current()) return { status: 'unavailable' };
  if (scope.historyMinIso && (!Number.isFinite(Date.parse(scope.historyMinIso)) || from < Date.parse(scope.historyMinIso))) return { status: 'history-limited' };
  const rows: Extract<DayTreasuryFunding,{status:'available'}>['rows'] = [];
  const seen = new Set<string>();
  const pageSize = 100;
  const maxRows = 1000;
  try {
    for (let offset=0; offset<=maxRows; offset+=pageSize) {
      const requestSize = Math.min(pageSize,maxRows+1-offset);
      if (!scope.current()) return {status:'unavailable'};
      const {data,error}=await supabase.from('treasury_transactions')
        .select('id,branch_id,transaction_type,reference_number,amount,created_at')
        .eq('branch_id',report.branchId).eq('transaction_type','deposit')
        .gte('created_at',report.windowStart).lt('created_at',report.windowEnd)
        .order('created_at').order('id').range(offset,offset+requestSize-1);
      if (!scope.current() || error || !Array.isArray(data) || data.length>requestSize) return {status:'unavailable'};
      if (rows.length+data.length>maxRows) return {status:'truncated'};
      for (const row of data) {
        const value = typeof row.amount === 'string' || typeof row.amount === 'number' ? String(row.amount) : '';
        const recordedAt = typeof row.created_at === 'string' ? row.created_at : '';
        const time=Date.parse(recordedAt);
        if (typeof row.id !== 'string' || !row.id || seen.has(row.id) || row.branch_id!==report.branchId
          || row.transaction_type!=='deposit' || typeof row.reference_number!=='string' || !row.reference_number
          || !zoned(recordedAt) || time<from || time>=to || !value.trim() || !Number.isFinite(Number(value)) || Number(value)<=0)
          return {status:'unavailable'};
        seen.add(row.id); rows.push({reference:row.reference_number,recordedAt,amount:value});
      }
      if (data.length<requestSize || offset===maxRows) return {status:'available',rows};
    }
  } catch { return {status:'unavailable'}; }
  return {status:'truncated'};
}

export function dayTreasuryFundingHtml(funding: DayTreasuryFunding | undefined, lang: Language): string {
  const ar=lang==='ar';
  if (!funding) return '';
  const title=ar?'إيداعات الخزينة المسجلة — بيان منفصل':'Recorded treasury deposits — separate evidence';
  const note=ar?'حركات تمويل للخزينة حسب وقت تسجيلها في فترة التقرير، وليست مبيعات أو إيرادات أو رصيد درج الوردية. هذا بيان من سجل الحركات الحالي، وليس جزءًا من نسخة الإغلاق المحفوظة. عملة الحركة وقت التسجيل غير متاحة؛ لم تُحوّل أو تُجمع المبالغ.':'Treasury funding recorded during the report window, not sales, revenue or shift drawer cash. This is separate evidence from the current transaction register, not part of the saved closing snapshot. Recorded transaction currency is unavailable; amounts have not been converted or aggregated.';
  const body=funding.status==='available'
    ? funding.rows.length
      ? `<table><thead><tr><th>${ar?'المرجع':'Reference'}</th><th>${ar?'وقت التسجيل':'Recorded at'}</th><th class="num">${ar?'المبلغ المسجل':'Recorded amount'}</th></tr></thead><tbody>${funding.rows.map(row=>`<tr><td>${escapeHtml(row.reference)}</td><td>${escapeHtml(formatDateTime(row.recordedAt,lang))}</td><td class="num">${escapeHtml(row.amount)}</td></tr>`).join('')}</tbody></table>`
      : `<p>${ar?'لا توجد إيداعات مسجلة ظاهرة في الفترة.':'No visible recorded deposits in the report window.'}</p>`
    : `<p role="status">${funding.status==='history-limited'?(ar?'صلاحية السجل لا تغطي الفترة كاملة؛ لم تُعرض مبالغ جزئية.':'History access does not cover the full window; partial amounts are not displayed.'):funding.status==='truncated'?(ar?'عدد حركات الإيداع يتجاوز حد العرض الآمن (1000). راجع سجل الخزينة؛ لم تُعرض مبالغ جزئية.':'The deposit count exceeds the safe display limit (1000). Review the treasury register; partial amounts are not displayed.'):(ar?'تعذر التحقق من سجل الإيداعات؛ لم يُفترض أي مبلغ.':'The deposit register could not be verified; no amount is assumed.')}</p>`;
  return `<section data-day-treasury-funding="${funding.status}"><h2>${title}</h2><p>${note}</p>${body}</section>`;
}
