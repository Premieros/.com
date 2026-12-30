import { escapeHtml, formatDateTime } from '@/lib/format';
import type { Language } from '@/lib/types';

export interface RecordedTestSaleAdjustment {
  eventId: string;
  saleId: string;
  invoiceNumber: string | null;
  occurredAt: string;
  signedCash: number;
  signedRevenue: number;
  signedVat: number;
}
export type RecordedTestSaleAdjustments =
  | { status: 'recorded'; signedCash: number; events: RecordedTestSaleAdjustment[] }
  | { status: 'unavailable' };

const unavailable: RecordedTestSaleAdjustments = { status: 'unavailable' };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const signedAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value <= 0;

/** Consume only the native recorded evidence; never infer or create a
 * correction from a sale/refund/expected amount. Older snapshots omit this
 * field entirely and must not acquire a made-up zero or adjustment. */
export function parseRecordedTestSaleAdjustments(value: unknown, invoices: ReadonlyMap<string, string>): RecordedTestSaleAdjustments | undefined {
  if (!object(value) || (!['test_adjustments', 'signed_test_cash_adjustment', 'recorded_net_movement_before_test_adjustments', 'recorded_cash_before_test_adjustments', 'recorded_net_before_test_adjustments'].some(key => Object.prototype.hasOwnProperty.call(value, key)))) return undefined;
  const rows = value.test_adjustments;
  if (!Array.isArray(rows) || !rows.length || !signedAmount(value.signed_test_cash_adjustment)) return unavailable;
  const ids = new Set<string>();
  const events: RecordedTestSaleAdjustment[] = [];
  for (const row of rows) {
    if (!object(row) || row.event_type !== 'test_neutralization' || !text(row.event_id) || ids.has(row.event_id)
      || !text(row.sale_id) || !text(row.occurred_at) || !Number.isFinite(Date.parse(row.occurred_at))
      || !signedAmount(row.signed_cash) || !signedAmount(row.signed_revenue) || !signedAmount(row.signed_vat)) return unavailable;
    ids.add(row.event_id);
    const invoice = invoices.get(row.sale_id);
    events.push({ eventId: row.event_id, saleId: row.sale_id, invoiceNumber: text(invoice) ? invoice : null,
      occurredAt: row.occurred_at, signedCash: row.signed_cash, signedRevenue: row.signed_revenue, signedVat: row.signed_vat });
  }
  // Check source parity only. Display the recorded aggregate and each recorded
  // amount verbatim, without recomputing any sale, tax, drawer or closing total.
  const verifiedAggregate = events.reduce((sum, event) => sum + event.signedCash, 0);
  if (Math.abs(verifiedAggregate - value.signed_test_cash_adjustment) > 0.005) return unavailable;
  return { status: 'recorded', signedCash: value.signed_test_cash_adjustment, events };
}

/** Validate native day summary parity against its separately recorded event.
 * No values are replaced or recreated: the caller displays the original
 * recorded result, or marks corrected totals unavailable. */
export function verifyRecordedTestSaleDayTotals(raw: Record<string, unknown>, evidence: RecordedTestSaleAdjustments): boolean {
  if (evidence.status !== 'recorded') return false;
  const originalNet = raw.recorded_net_before_test_adjustments, originalCash = raw.recorded_cash_before_test_adjustments;
  const net = raw.net_sales, cash = raw.cash_sales;
  if (typeof originalNet !== 'number' || !Number.isFinite(originalNet) || typeof originalCash !== 'number' || !Number.isFinite(originalCash)
    || typeof net !== 'number' || !Number.isFinite(net) || typeof cash !== 'number' || !Number.isFinite(cash)) return false;
  return Math.abs(originalNet+evidence.signedCash-net)<=0.005 && Math.abs(originalCash+evidence.signedCash-cash)<=0.005;
}

const heading = (ar: boolean) => ar ? 'تصحيح فاتورة اختبار مسجل' : 'Recorded test receipt correction';
const note = (ar: boolean) => ar
  ? 'تصحيح محاسبي مستقل؛ لم يتم استلام أو صرف نقود فعلية. لا يمثل مرتجعاً جديداً.'
  : 'Separate accounting correction; no physical cash was received or paid. This is not a new refund.';
const missing = (ar: boolean) => ar ? 'تفاصيل التصحيح المسجل غير متاحة؛ لم تُفترض أية مبالغ.' : 'Recorded correction details are unavailable; no amounts were inferred.';
const cashLabel = (ar: boolean) => ar ? 'تصحيح النقدية المسجل' : 'Recorded cash adjustment';
const revenueLabel = (ar: boolean) => ar ? 'تصحيح الإيراد بالقيد' : 'Recorded journal revenue adjustment';
const vatLabel = (ar: boolean) => ar ? 'تصحيح الضريبة بالقيد' : 'Recorded journal VAT adjustment';
const invoiceLabel = (ar: boolean) => ar ? 'الفاتورة الأصلية' : 'Original invoice';

export function recordedTestSaleAdjustmentText(
  evidence: RecordedTestSaleAdjustments | undefined, lang: Language, money: (n: number) => string,
): string[] {
  if (!evidence) return [];
  const ar = lang === 'ar';
  if (evidence.status === 'unavailable') return [heading(ar), missing(ar)];
  return [heading(ar), note(ar), ...evidence.events.flatMap(event => [
    ...(event.invoiceNumber ? [invoiceLabel(ar) + ': ' + event.invoiceNumber] : []),
    formatDateTime(event.occurredAt, lang),
    cashLabel(ar) + ': ' + money(event.signedCash),
    revenueLabel(ar) + ': ' + money(event.signedRevenue),
    vatLabel(ar) + ': ' + money(event.signedVat),
  ])];
}

export function recordedTestSaleAdjustmentHtml(
  evidence: RecordedTestSaleAdjustments | undefined, lang: Language, money: (n: number) => string, headingClass: string,
): string {
  if (!evidence) return '';
  const ar = lang === 'ar', e = escapeHtml;
  const title = '<h3 class="' + e(headingClass) + '">' + e(heading(ar)) + '</h3>';
  if (evidence.status === 'unavailable') return '<section data-recorded-test-adjustment="unavailable">' + title + '<p>' + e(missing(ar)) + '</p></section>';
  return '<section data-recorded-test-adjustment="recorded" style="overflow-wrap:anywhere">' + title
    + '<p style="font-size:10px">' + e(note(ar)) + '</p>'
    + evidence.events.map(event => '<div data-recorded-test-adjustment-row style="margin:4px 0">'
      + (event.invoiceNumber ? '<p>' + e(invoiceLabel(ar)) + ': ' + e(event.invoiceNumber) + '</p>' : '')
      + '<p style="font-size:10px">' + e(formatDateTime(event.occurredAt, lang)) + '</p>'
      + '<div class="flex justify-between" style="display:flex;justify-content:space-between;gap:2mm"><span>' + e(cashLabel(ar)) + '</span><b>' + e(money(event.signedCash)) + '</b></div>'
      + '<div class="flex justify-between" style="display:flex;justify-content:space-between;gap:2mm"><span>' + e(revenueLabel(ar)) + '</span><b>' + e(money(event.signedRevenue)) + '</b></div>'
      + '<div class="flex justify-between" style="display:flex;justify-content:space-between;gap:2mm"><span>' + e(vatLabel(ar)) + '</span><b>' + e(money(event.signedVat)) + '</b></div></div>').join('')
    + '</section>';
}
