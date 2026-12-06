type ReportRow = Record<string, unknown>;

export interface ReportRowContract {
  text?: readonly string[];
  numbers?: readonly string[];
}

export function incompleteReportPayload(report: string, branchId: string): never {
  throw new Error(`FINANCIAL_REPORT_INCOMPLETE:${report}:${branchId}:INVALID_PAYLOAD`);
}

export function isReportRecord(value: unknown): value is ReportRow {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function isRecordedNumber(value: unknown): boolean {
  return (typeof value === 'number' || (typeof value === 'string' && value.trim() !== ''))
    && Number.isFinite(Number(value));
}

export function requireCompleteReportRow<T>(
  value: T, report: string, branchId: string, contract: ReportRowContract,
): T & ReportRow {
  if (
    !isReportRecord(value)
    || contract.text?.some((key) => typeof value[key] !== 'string' || !value[key].trim())
    || contract.numbers?.some((key) => !isRecordedNumber(value[key]))
  ) {
    incompleteReportPayload(report, branchId);
  }
  return value;
}

export function requireCompleteReportRows(
  value: unknown, report: string, branchId: string, contract: ReportRowContract,
): ReportRow[] {
  if (!Array.isArray(value)) incompleteReportPayload(report, branchId);
  return value.map((row: unknown) => requireCompleteReportRow(row, report, branchId, contract));
}

export function requireIncomeStatementAmounts<T>(value: T, branchId: string): T & ReportRow {
  return requireCompleteReportRow(value, 'income', branchId, {
    numbers: ['revenue', 'discount', 'net_revenue', 'cogs', 'gross_profit', 'expenses', 'net_income'],
  });
}

export function requireAgingSummaryAmounts<T>(value: T, branchId: string): T & ReportRow {
  const report = 'aging_summary';
  const row = requireCompleteReportRow(value, report, branchId, { numbers: ['ar_open', 'ap_open'] });
  const buckets = { numbers: ['0_30', '31_60', '61_90', '90_plus'] };
  requireCompleteReportRow(row.ar, report, branchId, buckets);
  requireCompleteReportRow(row.ap, report, branchId, buckets);
  return row;
}

export function requireDailyClosingRows(
  value: unknown, branchId: string, from: string, to: string,
): ReportRow[] {
  const report = 'daily_closing_range';
  if (!isReportRecord(value) || value.branch_id !== branchId || value.from_date !== from || value.to_date !== to) {
    incompleteReportPayload(report, branchId);
  }
  const rows = requireCompleteReportRows(value.rows, report, branchId, {
    text: ['business_date', 'daily_close_status'],
    numbers: ['gross_sales', 'discounts', 'taxes', 'returns', 'net_sales', 'cash', 'card', 'transfer',
      'credit', 'legacy_bank', 'other_payment', 'expenses', 'cash_purchases', 'cash_after_outflows',
      'invoice_count', 'shift_count'],
  });
  // The range contract emits one result per calendar day, including genuine zero-activity days.
  const dateKey = (value: unknown): number => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const date = new Date(`${value}T00:00:00Z`);
    const time = date.getTime();
    return Number.isFinite(time) && date.toISOString().slice(0, 10) === value ? time : NaN;
  };
  const start = dateKey(from);
  const end = dateKey(to);
  const seen = new Set<number>();
  for (const row of rows) {
    const day = dateKey(row.business_date);
    if (!Number.isFinite(day) || day < start || day > end || seen.has(day)
      || (row.daily_close_status !== 'open' && row.daily_close_status !== 'closed')) {
      incompleteReportPayload(report, branchId);
    }
    seen.add(day);
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start
    || seen.size !== ((end - start) / 86_400_000) + 1) {
    incompleteReportPayload(report, branchId);
  }
  return rows;
}
