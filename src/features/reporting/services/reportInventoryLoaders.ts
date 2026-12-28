import { supabase } from '@/api';
import { reporting, type ProductSalesReportRow } from '@/api/domains/reporting';
import { requireFinancialReport } from './requireFinancialReport';
import { fetchAllReportRows, type RangePageQuery } from '../fetchAllReportRows';
import {
  applyProductScopedFilters,
  applySaleItemFilters,
  type EqBuilder,
  type ReportFilters,
} from '../reportFilters';

const filterQ = <T,>(
  q: T,
  filters: ReportFilters,
  applier: (builder: EqBuilder, filters: ReportFilters) => EqBuilder,
): T => applier(q as unknown as EqBuilder, filters) as unknown as T;

const fetchRows = <T,>(query: unknown): Promise<T[]> =>
  fetchAllReportRows(query as RangePageQuery<T>);

type ProductPeriod = {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
  filters: ReportFilters;
};

async function loadProductPeriodRows(args: ProductPeriod, salesRevenue: boolean): Promise<Record<string, unknown>[]> {
  // Revenue allocation needs every line of the included invoice as its denominator.
  // Quantity-only reports can filter products/categories before transferring rows.
  const columns = salesRevenue
    ? 'sale_id, product_id, product_name_snapshot, product_category_id_snapshot, quantity, refunded_quantity, total, refunded_amount'
    : 'product_id, product_name_snapshot, product_category_id_snapshot, quantity, refunded_quantity';
  const sale = 'sale:sales!inner(created_at, branch_id, status, order_type, warehouse_id, cashier_id, customer_id, payment_method, total, refunded_amount)';
  let query = supabase.from('sale_items').select(`${columns}, ${sale}`)
    .gte('sale.created_at', args.fromTs).lt('sale.created_at', args.toExclusiveTs)
    .order('id');
  if (args.branchIds?.length) query = query.in('sale.branch_id', args.branchIds);
  else if (args.branchId) query = query.eq('sale.branch_id', args.branchId);
  else return [];
  const filters = salesRevenue ? { ...args.filters, product: undefined, category: undefined } : args.filters;
  return fetchRows<Record<string, unknown>>(filterQ(query, filters, applySaleItemFilters));
}

export function loadSalesByProductItems(args: ProductPeriod) {
  return loadProductPeriodRows(args, true);
}

/** Return null only when the additive RPC has not reached this database yet. */
export async function loadSalesByProductSummary(args: ProductPeriod): Promise<ProductSalesReportRow[] | null> {
  const branches = args.branchIds?.length ? args.branchIds : args.branchId ? [args.branchId] : [];
  if (!branches.length) return [];
  const result = await reporting.getSalesByProductReport({
    p_branch_ids: branches,
    p_from: args.fromTs,
    p_to: args.toExclusiveTs,
    p_warehouse_id: args.filters.warehouse || null,
    p_cashier_id: args.filters.cashier || null,
    p_customer_id: args.filters.customer || null,
    p_order_type: args.filters.order_type || null,
    p_payment_method: args.filters.payment_method || null,
    p_status: args.filters.status || null,
    p_product_id: args.filters.product || null,
    p_category_id: args.filters.category || null,
  });
  if (result.error?.code === 'PGRST202') return null;
  const rows = requireFinancialReport(result, 'sales_by_product', branches[0]);
  const valid = Array.isArray(rows) && rows.every(row =>
    row && branches.includes(row.branch_id)
    && (row.product_id === null || typeof row.product_id === 'string')
    && (row.product_name === null || typeof row.product_name === 'string')
    && Number.isFinite(row.quantity) && row.quantity >= 0
    && Number.isSafeInteger(row.net_cents) && row.net_cents >= 0
  );
  if (!valid || !Number.isSafeInteger(rows.reduce((sum, row) => sum + row.net_cents, 0))) {
    throw new Error(`FINANCIAL_REPORT_INCOMPLETE:sales_by_product:${branches[0]}:INVALID_PAYLOAD`);
  }
  return rows;
}

export function loadTopConsumedProductItems(args: ProductPeriod) {
  return loadProductPeriodRows(args, false);
}

export async function loadComponentConsumptionRows(args: {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
  filters: ReportFilters;
}): Promise<Record<string, unknown>[]> {
  let q = supabase
    .from('stock_transactions')
    .select('branch_id, product_id, product_name_snapshot, product_category_id_snapshot, quantity, unit_cost, created_at, warehouse:warehouses(name)')
    .eq('component_flow', true)
    .eq('transaction_type', 'sale')
    .gte('created_at', args.fromTs)
    .lt('created_at', args.toExclusiveTs);
  if (args.branchIds?.length) q = q.in('branch_id', args.branchIds);
  else if (args.branchId) q = q.eq('branch_id', args.branchId);
  q = filterQ(q, { ...args.filters, category: undefined }, applyProductScopedFilters);
  const rows = await fetchRows<Record<string, unknown>>(q);
  if (args.filters.category && rows.some((row) => row.product_category_id_snapshot == null)) {
    throw new Error('FINANCIAL_REPORT_INCOMPLETE:component_consumption:HISTORICAL_CATEGORY_NOT_RECORDED');
  }
  return args.filters.category ? rows.filter((row) => row.product_category_id_snapshot === args.filters.category) : rows;
}

export async function loadTopConsumedComponentRows(args: {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
  filters: ReportFilters;
}): Promise<Record<string, unknown>[]> {
  let q = supabase
    .from('stock_transactions')
    .select('branch_id, product_id, product_name_snapshot, product_category_id_snapshot, quantity')
    .eq('component_flow', true)
    .eq('transaction_type', 'sale')
    .gte('created_at', args.fromTs)
    .lt('created_at', args.toExclusiveTs);
  if (args.branchIds?.length) q = q.in('branch_id', args.branchIds);
  else if (args.branchId) q = q.eq('branch_id', args.branchId);
  q = filterQ(q, { ...args.filters, category: undefined }, applyProductScopedFilters);
  const rows = await fetchRows<Record<string, unknown>>(q);
  if (args.filters.category && rows.some((row) => row.product_category_id_snapshot == null)) {
    throw new Error('FINANCIAL_REPORT_INCOMPLETE:top_consumed_components:HISTORICAL_CATEGORY_NOT_RECORDED');
  }
  return args.filters.category ? rows.filter((row) => row.product_category_id_snapshot === args.filters.category) : rows;
}

export async function loadProductBranchRows(productIds: string[]): Promise<Array<{ id: string; branch_id: string }>> {
  if (productIds.length === 0) return [];
  const { data } = await supabase.from('products').select('id, branch_id').in('id', productIds);
  return (data || []) as Array<{ id: string; branch_id: string }>;
}

export async function loadLowStockSources(branchId: string | null, branchIds?: string[]): Promise<{
  rawMasters: Record<string, unknown>[];
  rawBalances: Record<string, unknown>[];
  unitMasters: Record<string, unknown>[];
  unitBatches: Record<string, unknown>[];
}> {
  let rawMasterQuery = supabase.from('raw_materials').select('id,branch_id,name,code,min_stock,is_active').eq('is_active', true);
  let rawBalanceQuery = supabase.from('raw_material_inventory').select('raw_material_id,branch_id,quantity,min_stock');
  let unitMasterQuery = supabase.from('inventory_units').select('id,branch_id,name,barcode,min_stock,low_stock_threshold,is_active').eq('is_active', true);
  let unitBatchQuery = supabase.from('inventory_unit_batches').select('unit_id,branch_id,quantity');

  if (branchIds?.length) {
    rawMasterQuery = rawMasterQuery.in('branch_id', branchIds);
    rawBalanceQuery = rawBalanceQuery.in('branch_id', branchIds);
    unitMasterQuery = unitMasterQuery.in('branch_id', branchIds);
    unitBatchQuery = unitBatchQuery.in('branch_id', branchIds);
  } else if (branchId) {
    rawMasterQuery = rawMasterQuery.eq('branch_id', branchId);
    rawBalanceQuery = rawBalanceQuery.eq('branch_id', branchId);
    unitMasterQuery = unitMasterQuery.eq('branch_id', branchId);
    unitBatchQuery = unitBatchQuery.eq('branch_id', branchId);
  }

  const [rawMasters, rawBalances, unitMasters, unitBatches] = await Promise.all([
    fetchRows<Record<string, unknown>>(rawMasterQuery),
    fetchRows<Record<string, unknown>>(rawBalanceQuery),
    fetchRows<Record<string, unknown>>(unitMasterQuery),
    fetchRows<Record<string, unknown>>(unitBatchQuery),
  ]);

  return { rawMasters, rawBalances, unitMasters, unitBatches };
}

export async function loadWasteRows(args: {
  branchId: string | null;
  branchIds?: string[];
  fromTs: string;
  toExclusiveTs: string;
}): Promise<Record<string, unknown>[]> {
  let q = supabase
    .from('waste_entries')
    .select('id, branch_id, created_at, waste_type, quantity, unit_cost, total_cost, reason, product_name_snapshot, raw_material_name_snapshot, inventory_unit_name_snapshot, warehouse:warehouses(name)')
    .gte('created_at', args.fromTs)
    .lt('created_at', args.toExclusiveTs);
  if (args.branchIds?.length) q = q.in('branch_id', args.branchIds);
  else if (args.branchId) q = q.eq('branch_id', args.branchId);
  return fetchRows<Record<string, unknown>>(q);
}


export async function loadInventoryBatchRows(args: {
  branchId: string | null;
  branchIds?: string[];
  warehouseId?: string;
}): Promise<{
  rawRows: Record<string, unknown>[];
  unitRows: Record<string, unknown>[];
}> {
  if (!args.branchIds?.length && !args.branchId) return {rawRows:[],unitRows:[]};
  let rawQuery = supabase
    .from('raw_material_batches')
    .select('branch_id,warehouse_id,quantity,raw_material:raw_materials(id,name,code,min_stock),warehouse:warehouses(name)');
  let unitQuery = supabase
    .from('inventory_unit_batches')
    .select('branch_id,warehouse_id,quantity,unit:inventory_units(id,name,barcode,min_stock,low_stock_threshold),warehouse:warehouses(name)');

  if (args.branchIds?.length) {
    rawQuery = rawQuery.in('branch_id', args.branchIds);
    unitQuery = unitQuery.in('branch_id', args.branchIds);
  } else if (args.branchId) {
    rawQuery = rawQuery.eq('branch_id', args.branchId);
    unitQuery = unitQuery.eq('branch_id', args.branchId);
  }
  if (args.warehouseId) {
    rawQuery = rawQuery.eq('warehouse_id', args.warehouseId);
    unitQuery = unitQuery.eq('warehouse_id', args.warehouseId);
  }

  const [rawRows, unitRows] = await Promise.all([
    fetchRows<Record<string, unknown>>(rawQuery),
    fetchRows<Record<string, unknown>>(unitQuery),
  ]);
  return { rawRows, unitRows };
}
