import { describe, expect, it } from 'vitest';
import {
  requireAgingSummaryAmounts, requireCompleteReportRow, requireCompleteReportRows, requireDailyClosingRows,
  requireIncomeStatementAmounts, readDailyClosingCoverage,
} from '@/features/reporting/services/requireCompleteReportPayload';

const branch = '0e9d0cee-ccd6-4bf9-a8ee-fc5448665d81';
const from = '2026-11-30';
const to = '2026-12-02';
const day = (business_date: string) => ({
  business_date, daily_close_status: 'closed', gross_sales: 0, discounts: 0, taxes: 0,
  returns: 0, net_sales: '0', cash: 0, card: 0, transfer: 0, credit: 0, legacy_bank: 0,
  other_payment: 0, expenses: 0, cash_purchases: 0, cash_after_outflows: 0, invoice_count: 0, shift_count: 0,
});
const range = (rows: unknown[], branch_id = branch) => ({ branch_id, from_date: from, to_date: to, rows });

describe('recorded report completeness', () => {
  it('keeps legitimate zero values and explicit empty row arrays', () => {
    expect(requireCompleteReportRows([], 'raw_material_consumption', branch, { numbers: ['closing_quantity'] })).toEqual([]);
    expect(requireCompleteReportRow({ net_sales: '0' }, 'raw_material_financial', branch, { numbers: ['net_sales'] }))
      .toEqual({ net_sales: '0' });
  });

  it.each([undefined, null, '', ' ', false, Infinity, 'not a number'])('rejects a missing or invalid amount (%s)', (net_sales) => {
    expect(() => requireCompleteReportRow({ net_sales }, 'raw_material_financial', branch, { numbers: ['net_sales'] }))
      .toThrow(`FINANCIAL_REPORT_INCOMPLETE:raw_material_financial:${branch}:INVALID_PAYLOAD`);
  });

  it('does not turn a missing row list into a genuine empty result', () => {
    expect(() => requireCompleteReportRows(undefined, 'raw_material_consumption', branch, {})).toThrow('INVALID_PAYLOAD');
  });

  it('requires all income totals, without treating a genuine zero as missing', () => {
    const income = { revenue: 0, discount: 0, net_revenue: 0, cogs: 0, gross_profit: 0, expenses: 0, net_income: 0 };
    expect(requireIncomeStatementAmounts(income, branch)).toEqual(income);
    expect(() => requireIncomeStatementAmounts({ ...income, discount: undefined }, branch)).toThrow('income:');
  });

  it('does not combine a missing receivables or payables bucket into an all-branches total', () => {
    const buckets = { '0_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0 };
    const aging = { ar_open: 0, ap_open: 0, ar: buckets, ap: buckets };
    expect(requireAgingSummaryAmounts(aging, branch)).toEqual(aging);
    expect(() => requireAgingSummaryAmounts({ ...aging, ap: { ...buckets, '61_90': undefined } }, branch)).toThrow('aging_summary:');
  });

  it('accepts a complete date range crossing a month boundary, including zero-activity days', () => {
    expect(requireDailyClosingRows(range([day(from), day('2026-12-01'), day(to)]), branch, from, to)).toHaveLength(3);
  });

  it('retains recorded days and their present fields without replacing a missing amount', () => {
    expect(readDailyClosingCoverage(range([day(from), { ...day('2026-12-01'), net_sales: null }, day(to)]), branch, from, to))
      .toEqual({ complete: false, rows: [day(from), { ...day('2026-12-01'), net_sales: null }, day(to)] });
  });

  it.each([
    range([day(from), day(to)]),
    range([day(from), day(from), day(to)]),
    range([day(from), day('2026-11-31'), day(to)]),
    range([day(from), day('2026-12-01'), day(to)], 'different-branch'),
    range([day(from), { ...day('2026-12-01'), net_sales: null }, day(to)]),
  ])('does not total or export a daily range with a failed, wrong or malformed day', (payload) => {
    expect(() => requireDailyClosingRows(payload, branch, from, to)).toThrow('FINANCIAL_REPORT_INCOMPLETE:daily_closing_range');
  });
});
