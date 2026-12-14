import { supabase } from '@/api';
import type { PartyStatementRow } from '@/lib/types';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function statementLineId(value: unknown): string | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,18}$/.test(value)) return null;
  return value.length < 19 || value <= '9223372036854775807' ? value : null;
}

export function isStatementInvoiceRow(row: PartyStatementRow): boolean {
  return row.reference_type === 'sale' && statementLineId(row.line_id) !== null;
}

export function dailyCustomerStatement(rows: PartyStatementRow[], opening: number) {
  const dates = new Map<string, { debit: number; credit: number }>();
  for (const row of rows) {
    const total = dates.get(row.entry_date) ?? { debit: 0, credit: 0 };
    total.debit += Math.round(Number(row.debit) * 100);
    total.credit += Math.round(Number(row.credit) * 100);
    dates.set(row.entry_date, total);
  }
  let balance = Math.round(Number(opening) * 100);
  return [...dates.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, total]) => {
    balance += total.debit - total.credit;
    return { date, debit: total.debit / 100, credit: total.credit / 100, balance: balance / 100 };
  });
}

export async function resolveCustomerInvoice({ row, branchId, customerId }: {
  row: PartyStatementRow;
  branchId: string;
  customerId: string;
}): Promise<string | null> {
  const lineId = statementLineId(row.line_id);
  if (!lineId || row.reference_type !== 'sale' || !UUID.test(branchId) || !UUID.test(customerId)) return null;

  // The journal line is the statement row's durable ID. A display invoice
  // number is not unique across branches and may not identify legacy records.
  const entryResult = await supabase.from('journal_entry_lines')
    .select('entry:journal_entries!inner(reference_id)')
    .eq('id', lineId)
    .eq('customer_id', customerId)
    .eq('entry.branch_id', branchId)
    .eq('entry.entry_date', row.entry_date)
    .eq('entry.reference_type', 'sale')
    .maybeSingle();
  const entry = entryResult.data?.entry as unknown as { reference_id: string | null } | null;
  const id = entry?.reference_id;
  if (entryResult.error || !id || !UUID.test(id)) return null;

  const saleResult = await supabase.from('sales')
    .select('id')
    .eq('id', id)
    .eq('branch_id', branchId)
    .eq('customer_id', customerId)
    .eq('is_archived', false)
    .maybeSingle();
  return !saleResult.error && saleResult.data?.id === id ? id : null;
}
