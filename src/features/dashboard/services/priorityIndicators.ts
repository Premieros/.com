import { reporting, supabase } from '@/api';
import { readBranchBatches } from '@/features/reporting/readBranchBatches';
import { dashboardNumber } from './dashboardCompleteness';

export type PriorityIndicator = { value: number | null; incomplete: boolean };
export type PriorityScope = 'consumption' | 'stock';
type Evidence = number | PriorityIndicator | null;

function responseAmount(value: unknown) {
  return dashboardNumber(value);
}

export function combinePriorityEvidence(rows: readonly Evidence[]): PriorityIndicator {
  let value: number | null = null;
  let incomplete = rows.length === 0;
  for (const row of rows) {
    const amount = typeof row === 'number' ? row : row?.value ?? null;
    incomplete ||= amount === null || (typeof row === 'object' && Boolean(row?.incomplete));
    if (amount !== null) value = (value ?? 0) + amount;
  }
  return Number.isFinite(value) ? { value, incomplete } : { value: null, incomplete: true };
}

async function loadStock(branchIds: string[]): Promise<PriorityIndicator> {
  const size = 1000;
  const seen = new Set<string>();
  let totalRows: number | undefined;
  let valuedRows = 0;
  let failed = false;
  let sum = 0;
  for (let offset = 0; totalRows === undefined || offset < totalRows; offset += size) {
    const page = await supabase.from('v_current_stock_position')
      .select('branch_id,item_type,item_id,warehouse_id,quantity,current_stock_value,cost_source', offset === 0 ? { count: 'exact' } : undefined)
      .in('branch_id', branchIds)
      .order('branch_id').order('item_type').order('item_id').order('warehouse_id')
      .range(offset, offset + size - 1);
    if (offset === 0) totalRows = page.count ?? undefined;
    if (page.error || !Array.isArray(page.data) || totalRows === undefined || !Number.isSafeInteger(totalRows)
      || totalRows < 0 || page.data.length !== Math.min(size, totalRows - offset)) { failed = true; break; }
    for (const row of page.data) {
      if (!branchIds.includes(row.branch_id)) continue;
      const key = JSON.stringify([row.branch_id, row.item_type, row.item_id, row.warehouse_id]);
      if (seen.has(key)) continue;
      seen.add(key);
      const quantity = responseAmount(row.quantity);
      const value = responseAmount(row.current_stock_value);
      if (value === null || quantity === null || (quantity !== 0 && (!row.cost_source || row.cost_source === 'unknown'))) continue;
      valuedRows += 1;
      sum += value;
    }
  }
  return {
    value: Number.isFinite(sum) && ((totalRows === 0 && !failed) || valuedRows > 0) ? sum : null,
    incomplete: failed || totalRows === undefined || valuedRows !== totalRows || !Number.isFinite(sum),
  };
}

export async function loadPriorityIndicator(kind: PriorityScope, branchIds: string[], from: string, to: string): Promise<PriorityIndicator> {
  if (!branchIds.length) return { value: null, incomplete: true };
  if (kind === 'stock') return loadStock(branchIds).catch(() => ({ value: null, incomplete: true }));
  const rows = await readBranchBatches(branchIds, async branchId => {
    try {
      const result = await reporting.getRecordedRawConsumptionReport({
        p_branch_id: branchId, p_from_date: from, p_to_date: to, p_page: 0, p_page_size: 1,
      });
      const value = result.data;
      return !result.error && value?.branch_id === branchId && value.pricing_basis === 'recorded_ledger'
        && value.from === from && value.to === to ? responseAmount(value.summary?.total) : null;
    } catch { return null; }
  });
  return combinePriorityEvidence(rows);
}

export async function loadOutstandingBalances(branchIds: string[], asOf: string) {
  const rows = await readBranchBatches(branchIds, async branchId => {
    try {
      const result = await reporting.getAgingSummary({ p_branch_id: branchId, p_as_of: asOf });
      const data = !result.error && result.data?.as_of === asOf ? result.data : null;
      return { credit: responseAmount(data?.ar_open), payables: responseAmount(data?.ap_open) };
    } catch {
      return { credit: null, payables: null };
    }
  });
  return {
    credit: combinePriorityEvidence(rows.map(row => row.credit)),
    payables: combinePriorityEvidence(rows.map(row => row.payables)),
  };
}
