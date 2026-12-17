export type IncomingChequeRow = {
  id: string;
  branch_id: string;
  instrument_number: string;
  invoice_number: string;
  customer_name: string;
  amount: string;
  issued_on: string;
  due_on: string;
  state: 'pending' | 'cleared' | 'returned';
  overdue: boolean;
};

export type IncomingChequePage = { branch_id: string; has_more: boolean; rows: IncomingChequeRow[] };

// Explicit isolated transport, not a production RPC binding. The caller must
// supply a session-scoped adapter after the database/API contract is approved.
export type IncomingChequeLoader = (branchId: string) => Promise<unknown>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const day = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

export function parseIncomingChequePage(payload: unknown, branchId: string): IncomingChequePage | null {
  if (!branchId || !isRecord(payload) || payload.branch_id !== branchId ||
      typeof payload.has_more !== 'boolean' || !Array.isArray(payload.rows) || payload.rows.length > 100 ||
      (payload.has_more && payload.rows.length !== 100)) return null;
  const ids = new Set<string>();
  const rows: IncomingChequeRow[] = [];
  for (const row of payload.rows) {
    if (!isRecord(row) || !text(row.id) || ids.has(row.id) || row.branch_id !== branchId ||
      !text(row.instrument_number) || !text(row.invoice_number) || !text(row.customer_name) ||
      typeof row.amount !== 'string' || !/^\d{1,12}\.\d{2}$/.test(row.amount) || Number(row.amount) <= 0 ||
      !day(row.issued_on) || !day(row.due_on) || row.due_on < row.issued_on ||
      (row.state !== 'pending' && row.state !== 'cleared' && row.state !== 'returned') ||
      typeof row.overdue !== 'boolean' || (row.overdue && row.state !== 'pending')) return null;
    ids.add(row.id);
    rows.push({ id: row.id, branch_id: branchId, instrument_number: row.instrument_number,
      invoice_number: row.invoice_number, customer_name: row.customer_name, amount: row.amount,
      issued_on: row.issued_on, due_on: row.due_on, state: row.state, overdue: row.overdue });
  }
  return { branch_id: branchId, has_more: payload.has_more, rows };
}
