import { supabase } from '@/api';

export interface CurrentRawStockRow {
  branch_id: string;
  item_id: string;
  warehouse_id: string;
  item_name: string;
  quantity: number | string;
  unit_cost: number | string;
  current_stock_value: number | string;
  cost_source: string;
}
type Cursor = Pick<CurrentRawStockRow, 'branch_id' | 'item_id' | 'warehouse_id'>;
type Loader = (branches: string[], limit: number, cursor?: Cursor) => PromiseLike<{
  data: CurrentRawStockRow[] | null;
  error: unknown;
}>;

const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const tuple = (row: Cursor) => [row.branch_id, row.item_id, row.warehouse_id].join(':').toLowerCase();

const readPage: Loader = (branches, limit, cursor) => {
  let q = supabase.from('v_current_stock_position')
    .select('item_id,item_name,branch_id,warehouse_id,quantity,unit_cost,current_stock_value,cost_source')
    .eq('item_type', 'raw').in('branch_id', branches)
    .order('branch_id').order('item_id').order('warehouse_id').limit(limit);
  if (cursor) {
    const { branch_id: b, item_id: i, warehouse_id: w } = cursor;
    q = q.or(`branch_id.gt.${b},and(branch_id.eq.${b},item_id.gt.${i}),and(branch_id.eq.${b},item_id.eq.${i},warehouse_id.gt.${w})`);
  }
  return q as unknown as ReturnType<Loader>;
};

export async function loadCurrentRawStockRows(
  branchIds: Iterable<string>,
  read: Loader = readPage,
  limit = 500,
): Promise<CurrentRawStockRow[]> {
  const scopedBranches = [...new Set(branchIds)].sort();
  const result: CurrentRawStockRow[] = [];
  // Keep Branch query parameters bounded for multi-organization administrators.
  for (let offset = 0; offset < scopedBranches.length; offset += 30) {
    const branches = scopedBranches.slice(offset, offset + 30);
    const allowed = new Set(branches);
    let cursor: Cursor | undefined;
    for (;;) {
      const page = await read(branches, limit, cursor);
      if (page.error) throw page.error;
      if (!Array.isArray(page.data) || page.data.length > limit) throw new Error('CURRENT_STOCK_PAGE_INVALID');
      for (const row of page.data) {
        if (!allowed.has(row.branch_id) || !UUID.test(row.branch_id) || !UUID.test(row.item_id) || !UUID.test(row.warehouse_id)
          || (cursor && tuple(row) <= tuple(cursor))) throw new Error('CURRENT_STOCK_PAGE_INVALID');
        result.push(row);
        cursor = row;
      }
      if (page.data.length < limit) break;
    }
  }
  return result;
}
