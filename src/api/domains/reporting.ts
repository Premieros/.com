import type { ApiResult } from '../types';
import type { TrialBalanceRow, TrialBalanceSummary, GeneralLedgerRow, IncomeStatementResult, BalanceSheetResult, ArAgingRow, ApAgingRow, AgingSummaryResult, CashFlowRow, PartyStatementResult, TreasuryStatementResult, InventoryItemStatementResult } from '@/lib/types';
import { rpc } from '../rpc';

export type RecordedConsumptionMode = 'product' | 'unit';
export type RecordedConsumptionBreakdown = {
  branch_id: string; from: string; to: string; pricing_basis: 'recorded_ledger'; history_unlimited: boolean;
  group_by: RecordedConsumptionMode;
  rows: Array<{ item_id: string; item_name: string; item_code: string; unit_name: string;
    product_id: string | null; product_name: string | null;
    consumed_quantity: number; returned_quantity: number; net_quantity: number; consumption_value: number; zero_cost_movements: number }>;
  summary: { count: number; total: number; zero_cost_movements: number; unattributed_count: number; fingerprint: string };
};

export type RecordedRawConsumption = {
  branch_id: string; from: string; to: string; pricing_basis: 'recorded_ledger'; history_unlimited: boolean;
  rows: Array<{ raw_material_id: string; raw_material_name: string; raw_material_code: string; unit_name: string;
    consumed_quantity: number; returned_quantity: number; net_quantity: number; consumption_value: number; zero_cost_movements: number }>;
  summary: { count: number; total: number; zero_cost_movements: number; fingerprint: string };
};

export type PeriodCloseEvidenceRow = {
  business_date: string;
  closed_at: string;
  snapshot_available: boolean;
  net_sales: number | null;
};

export type EmployeeSalesReportRow = {
  branch_id: string;
  cashier_name: string | null;
  invoice_count: number;
  net_sales: number;
};

export type ProductSalesReportRow = {
  branch_id: string;
  product_id: string | null;
  product_name: string | null;
  quantity: number;
  net_cents: number;
};

export type ClosedDayDetailKind = 'sale_item' | 'stock_movement' | 'journal_line';
export type ClosedDayDetailPage = { status: 'day_not_closed' | 'historical_detail_unavailable' } | {
  status: 'recorded';
  captured_at: string;
  rows: { source_id: string; evidence: Record<string, unknown> }[];
  next_cursor: string | null;
};

export const reporting = {
  getSalesByProductReport(p: {
    p_branch_ids: string[]; p_from: string; p_to: string;
    p_warehouse_id: string | null; p_cashier_id: string | null; p_customer_id: string | null;
    p_order_type: string | null; p_payment_method: string | null; p_status: string | null;
    p_product_id: string | null; p_category_id: string | null;
  }): ApiResult<ProductSalesReportRow[]> { return rpc('get_sales_by_product_report', p); },
  getSalesByEmployeeReport(p: {
    p_branch_ids: string[]; p_from: string; p_to: string;
    p_warehouse_id: string | null; p_cashier_id: string | null; p_customer_id: string | null;
    p_order_type: string | null; p_payment_method: string | null; p_status: string | null; p_table_id: string | null;
  }): ApiResult<EmployeeSalesReportRow[]> { return rpc('get_sales_by_employee_report', p); },
  getPeriodCloseRecordedEvidence(p: { p_branch_id: string; p_from_date: string; p_to_date: string }): ApiResult<PeriodCloseEvidenceRow[]> {
    return rpc('get_period_close_recorded_evidence', p);
  },
  getClosedDayDetail(p: { p_branch_id: string; p_business_date: string; p_kind: ClosedDayDetailKind; p_after: string | null }): ApiResult<ClosedDayDetailPage> {
    return rpc('get_closed_day_detail', p);
  },
  getEmployeeReceivablesRecordedPeriod(p: { p_branch_id: string; p_from_date: string; p_to_date: string }): ApiResult<unknown> { return rpc('get_employee_receivables_recorded_period', p); },
  getRecordedConsumptionBreakdown(p: { p_branch_id: string; p_from_date: string; p_to_date: string; p_group_by: RecordedConsumptionMode; p_page: number; p_page_size: number }): ApiResult<RecordedConsumptionBreakdown> {
    return rpc('get_recorded_consumption_breakdown', p);
  },
  getRecordedRawConsumptionReport(p: { p_branch_id: string; p_from_date: string; p_to_date: string; p_page: number; p_page_size: number }): ApiResult<RecordedRawConsumption> { return rpc('get_recorded_raw_consumption_report', p); },
  getTrialBalance(p: { p_branch_id: string | null; p_to_date: string }): ApiResult<TrialBalanceRow[]> { return rpc('get_trial_balance', p); },
  getTrialBalanceSummary(p: { p_branch_id: string | null; p_to_date: string }): ApiResult<TrialBalanceSummary> { return rpc('get_trial_balance_summary', p); },
  getGeneralLedger(p: { p_branch_id: string | null; p_account_id: string | null; p_from_date: string | null; p_to_date: string | null }): ApiResult<GeneralLedgerRow[]> { return rpc('get_general_ledger', p); },
  getIncomeStatement(p: { p_branch_id: string | null; p_from_date: string; p_to_date: string }): ApiResult<IncomeStatementResult> { return rpc('get_income_statement', p); },
  getBalanceSheet(p: { p_branch_id: string | null; p_as_of: string }): ApiResult<BalanceSheetResult> { return rpc('get_balance_sheet', p); },
  getArAging(p: { p_branch_id: string | null; p_as_of: string }): ApiResult<ArAgingRow[]> { return rpc('get_ar_aging', p); },
  getApAging(p: { p_branch_id: string | null; p_as_of: string }): ApiResult<ApAgingRow[]> { return rpc('get_ap_aging', p); },
  getAgingSummary(p: { p_branch_id: string | null; p_as_of: string }): ApiResult<AgingSummaryResult> { return rpc('get_aging_summary', p); },
  getCashFlow(p: { p_branch_id: string | null; p_from_date: string; p_to_date: string }): ApiResult<CashFlowRow[]> { return rpc('get_cash_flow', p); },
  getPartyStatement(p: { p_branch_id: string | null; p_side: string; p_party_id: string | null; p_from_date: string | null; p_to_date: string | null }): ApiResult<PartyStatementResult> { return rpc('get_party_statement', p); },
  getTreasuryAccountStatement(p: { p_branch_id: string; p_treasury_account_id: string; p_from_date: string; p_to_date: string }): ApiResult<TreasuryStatementResult> { return rpc('get_treasury_account_statement', p); },
  getInventoryItemStatement(p: { p_branch_id: string; p_item_type: 'product' | 'raw_material'; p_item_id: string; p_warehouse_id: string | null; p_from_date: string | null; p_to_date: string | null }): ApiResult<InventoryItemStatementResult> { return rpc('get_inventory_item_statement', p); },
  getSalesByPaymentReport(p: { p_branch_id: string; p_from: string; p_to: string; p_payment_method: string | null; p_order_type: string | null; p_warehouse_id: string | null; p_cashier_id: string | null; p_status: string | null }): ApiResult<Record<string, unknown>> { return rpc('get_sales_by_payment_report', p); },
  getFinancialReconciliationReport(p: { p_branch_id: string; p_from: string; p_to: string }): ApiResult<Record<string, unknown>> { return rpc('get_financial_reconciliation_report', p); },
  getDashboardSalesSnapshot(p: { p_branch_id: string | null; p_current_from: string; p_current_to: string; p_previous_from: string; p_previous_to: string; p_granularity: 'hour' | 'day' | 'month'; p_timezone: string }): ApiResult<Record<string, unknown>> { return rpc('get_dashboard_sales_snapshot', p); },

  getDayClosingRangeReport(p: { p_branch_id: string; p_from_date: string; p_to_date: string }): ApiResult<Record<string, unknown>> { return rpc('get_day_closing_range_report', p); },
  getRawMaterialConsumptionReport(p: { p_branch_id: string; p_from_date: string; p_to_date: string }): ApiResult<Record<string, unknown>[]> { return rpc('get_raw_material_consumption_report', p); },
  getCurrentRawMaterialValuation(p: { p_branch_id: string }): ApiResult<Record<string, unknown>[]> { return rpc('get_current_raw_material_valuation', p); },
  getRawMaterialFinancialReport(p: { p_branch_id: string; p_from_date: string; p_to_date: string }): ApiResult<Record<string, unknown>> { return rpc('get_raw_material_financial_report', p); },
  getSalesComponentReconciliationReport(p: { p_branch_id: string; p_from_date: string; p_to_date: string }): ApiResult<Record<string, unknown>> { return rpc('get_sales_component_reconciliation_report', p); },

};
