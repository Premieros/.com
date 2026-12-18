import { describe, expect, it, vi } from 'vitest';
import { loadCurrentRawStockRows } from '@/features/reporting/services/currentRawStockRows';

const uuid = (i: number) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
const row = (branch: number, warehouse: number) => ({
  branch_id: uuid(branch), item_id: uuid(42), warehouse_id: uuid(warehouse), item_name: 'raw',
  quantity: -1, unit_cost: 2, current_stock_value: -2, cost_source: 'recorded',
});

describe('batched current raw-stock report', () => {
  it('reads twelve small branches in one request without losing signed balances', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => row(i + 1, 1));
    const read = vi.fn().mockResolvedValue({ data: rows, error: null });
    expect(await loadCurrentRawStockRows([...rows.map(x => x.branch_id).reverse(), uuid(1)], read)).toEqual(rows);
    expect(read).toHaveBeenCalledExactlyOnceWith(rows.map(x => x.branch_id), 500, undefined);
  });
  it('uses the last item and warehouse as the cursor between pages', async () => {
    const rows = [row(1, 1), row(1, 2), row(2, 1)];
    const read = vi.fn()
      .mockResolvedValueOnce({ data: rows.slice(0, 2), error: null })
      .mockResolvedValueOnce({ data: rows.slice(2), error: null });
    expect(await loadCurrentRawStockRows([uuid(1), uuid(2)], read, 2)).toEqual(rows);
    expect(read).toHaveBeenLastCalledWith([uuid(1), uuid(2)], 2, rows[1]);
  });
  it('refuses unscoped rows, incomplete results, and duplicates', async () => {
    for (const data of [[row(2, 1)], null, [row(1, 1), row(1, 1)]]) {
      await expect(loadCurrentRawStockRows([uuid(1)], vi.fn().mockResolvedValue({ data, error: null }))).rejects.toThrow('CURRENT_STOCK_PAGE_INVALID');
    }
  });
  it('does not query at all without branches', async () => {
    const read = vi.fn();
    expect(await loadCurrentRawStockRows([], read)).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });
});
