import { supabase } from '@/api';
import { reporting, type EmployeeSalesReportRow } from '@/api/domains/reporting';
import { netSaleAmount } from '../numericIntegrity';
import { requireFinancialReport } from './requireFinancialReport';
import { fetchAllReportRows, type RangePageQuery } from '../fetchAllReportRows';
import { applySalesFilters, type EqBuilder, type ReportFilters } from '../reportFilters';

const filterQ = <T,>(
  q: T,
  filters: ReportFilters,
  applier: (builder: EqBuilder, filters: ReportFilters) => EqBuilder,
): T => applier(q as unknown as EqBuilder, filters) as unknown as T;

const fetchRows = <T,>(query: unknown): Promise<T[]> =>
  fetchAllReportRows(query as RangePageQuery<T>);

type EmployeeSalesScope = {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
  filters: ReportFilters;
};

async function loadSalesByEmployeeRows(args: EmployeeSalesScope): Promise<Record<string, unknown>[]> {
  let q = supabase
    .from('sales')
    .select('branch_id, cashier_id, total, refunded_amount, users:users!fk_sales_cashier(full_name, email)')
    .gte('created_at', args.fromTs)
    .lt('created_at', args.toExclusiveTs)
    .order('id');
  if (args.branchIds?.length) q = q.in('branch_id', args.branchIds);
  else if (args.branchId) q = q.eq('branch_id', args.branchId);
  q = filterQ(q, args.filters, applySalesFilters);
  return fetchRows<Record<string, unknown>>(q);
}

export async function loadEmployeeSalesSummary(args: EmployeeSalesScope): Promise<EmployeeSalesReportRow[]> {
  const branches = args.branchIds?.length ? args.branchIds : args.branchId ? [args.branchId] : [];
  if (!branches.length) return [];
  const result = await reporting.getSalesByEmployeeReport({
    p_branch_ids: branches,
    p_from: args.fromTs,
    p_to: args.toExclusiveTs,
    p_warehouse_id: args.filters.warehouse || null,
    p_cashier_id: args.filters.cashier || null,
    p_customer_id: args.filters.customer || null,
    p_order_type: args.filters.order_type || null,
    p_payment_method: args.filters.payment_method || null,
    p_status: args.filters.status || null,
    p_table_id: args.filters.table || null,
  });
  if (result.error?.code !== 'PGRST202') {
    const rows = requireFinancialReport(result, 'sales_by_employee', branches[0]);
    if (!Array.isArray(rows) || rows.some(row =>
      !row || !branches.includes(row.branch_id)
      || !Number.isFinite(row.net_sales) || row.net_sales < 0
      || !Number.isSafeInteger(row.invoice_count) || row.invoice_count < 0
      || (row.cashier_name !== null && typeof row.cashier_name !== 'string')
    )) throw new Error(`FINANCIAL_REPORT_INCOMPLETE:sales_by_employee:${branches[0]}:INVALID_PAYLOAD`);
    return rows;
  }

  // Compatibility for environments where the additive RPC is still pending.
  const sales = await loadSalesByEmployeeRows(args);
  const groups = new Map<string, EmployeeSalesReportRow>();
  for (const sale of sales) {
    const branchId = String(sale.branch_id || '');
    const cashier = sale.users as { full_name?: string; email?: string } | null;
    const key = JSON.stringify([branchId, sale.cashier_id || null]);
    const row = groups.get(key) ?? {
      branch_id: branchId,
      cashier_name: cashier?.full_name || cashier?.email || null,
      net_sales: 0,
      invoice_count: 0,
    };
    row.net_sales += netSaleAmount(sale);
    row.invoice_count++;
    groups.set(key, row);
  }
  return [...groups.values()];
}

export async function loadDetailedInvoiceRows(args: {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
  filters: ReportFilters;
}): Promise<Record<string, unknown>[]> {
  let q = supabase
    .from('sales')
    .select('id, branch_id, invoice_number, total, paid_amount, refunded_amount, payment_method, status, created_at, customer:customers(name), cashier:users!fk_sales_cashier(full_name)')
    .gte('created_at', args.fromTs)
    .lt('created_at', args.toExclusiveTs)
    .order('created_at', { ascending: false });
  if (args.branchIds?.length) q = q.in('branch_id', args.branchIds);
  else if (args.branchId) q = q.eq('branch_id', args.branchId);
  q = filterQ(q, args.filters, applySalesFilters);
  return fetchRows<Record<string, unknown>>(q);
}

export async function loadCashierPerformanceRows(args: {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
}): Promise<Record<string, unknown>[]> {
  let q = supabase
    .from('sales')
    .select('branch_id, cashier_id, warehouse_id, total, refunded_amount, payment_method, status, created_at, users:users!fk_sales_cashier(full_name, email)')
    .gte('created_at', args.fromTs)
    .lt('created_at', args.toExclusiveTs);
  if (args.branchIds?.length) q = q.in('branch_id', args.branchIds);
  else if (args.branchId) q = q.eq('branch_id', args.branchId);
  return fetchRows<Record<string, unknown>>(q);
}

export async function loadReturnRows(args: {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
}): Promise<Record<string, unknown>[]> {
  let q = supabase
    .from('sales')
    .select('id, branch_id, invoice_number, total, refunded_amount, status, created_at, customer:customers(name), cashier:users!fk_sales_cashier(full_name)')
    .gte('created_at', args.fromTs)
    .lt('created_at', args.toExclusiveTs)
    .or('refunded_amount.gt.0,status.in.(returned,refunded,cancelled)');
  if (args.branchIds?.length) q = q.in('branch_id', args.branchIds);
  else if (args.branchId) q = q.eq('branch_id', args.branchId);
  return fetchRows<Record<string, unknown>>(q);
}
