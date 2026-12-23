import type { ApAgingRow, ArAgingRow, Language } from '@/lib/types';
import { formatFinancialCurrency } from '@/lib/format';

type BalanceRow = Pick<ApAgingRow, 'supplier_id' | 'open_amount'> | Pick<ArAgingRow, 'customer_id' | 'open_amount'>;

export function sumOpenBalances(groups: BalanceRow[][]) {
  const cents: Record<string, number> = {};
  for (const rows of groups) {
    for (const row of rows) {
      const id = 'customer_id' in row ? row.customer_id : row.supplier_id;
      const amount = row.open_amount;
      if (!id || amount == null || !Number.isFinite(Number(amount))) throw new Error('Invalid open balance');
      cents[id] = (cents[id] ?? 0) + Math.round(Number(amount) * 100);
    }
  }
  return Object.fromEntries(Object.entries(cents).map(([id, value]) => [id, value / 100]));
}

/** A verified zero is financial data; an unavailable balance is not zero. */
export function formatOpenBalance(amount: number | null | undefined, currency: string, lang: Language) {
  return amount == null || !Number.isFinite(amount) ? '—' : formatFinancialCurrency(amount, currency, lang);
}
