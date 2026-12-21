import type { ApAgingRow } from '@/lib/types';

export function sumOpenBalances(groups: Pick<ApAgingRow, 'supplier_id' | 'open_amount'>[][]) {
  const cents: Record<string, number> = {};
  for (const rows of groups) {
    for (const { supplier_id: id, open_amount: amount } of rows) {
      if (!id || amount == null || !Number.isFinite(Number(amount))) throw new Error('Invalid payable');
      cents[id] = (cents[id] ?? 0) + Math.round(Number(amount) * 100);
    }
  }
  return Object.fromEntries(Object.entries(cents).map(([id, value]) => [id, value / 100]));
}
