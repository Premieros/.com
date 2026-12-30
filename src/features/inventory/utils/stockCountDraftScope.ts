import type { Warehouse } from '@/lib/types';

export type StockCountWarehouse = Warehouse & { is_default?: boolean | null };
export interface StockCountDraftLine { item_id: string; counted_quantity: string; reason: string }

/** Choose only a real active warehouse in the authorized action branch. */
export function resolveStockCountWarehouse(
  warehouses: readonly StockCountWarehouse[], branchId: string, currentId = '',
): string {
  const available = warehouses.filter(w => w.is_active === true && w.branch_id === branchId);
  if (available.some(w => w.id === currentId)) return currentId;
  if (available.length === 1) return available[0].id;
  const defaults = available.filter(w => w.is_default === true);
  return defaults.length === 1 ? defaults[0].id : '';
}

/** A full count suggests every active branch material, but never a physical quantity. */
export function appendAllStockCountMaterials(
  existing: readonly StockCountDraftLine[], materialIds: readonly string[],
): StockCountDraftLine[] {
  const kept = existing.filter(line => line.item_id || line.counted_quantity.trim() || line.reason.trim());
  const seen = new Set(kept.map(line => line.item_id).filter(Boolean));
  const added: StockCountDraftLine[] = [];
  for (const id of materialIds) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    added.push({ item_id: id, counted_quantity: '', reason: '' });
  }
  return [...kept, ...added];
}
