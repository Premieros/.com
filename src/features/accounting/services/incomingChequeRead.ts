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

export type IncomingChequeCursor = { due_on: string; id: string };
export const INCOMING_CHEQUE_PAGE_SIZE = 20;
export type IncomingChequePage = { branch_id: string; has_more: boolean; next_cursor: IncomingChequeCursor | null; rows: IncomingChequeRow[] };

// Explicit isolated transport, not a production RPC binding. The caller must
// supply a session-scoped adapter after the database/API contract is approved.
export type IncomingChequeLoader = (branchId: string, cursor: IncomingChequeCursor | null) => Promise<unknown>;

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const day = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(v + 'T00:00:00Z');
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const after = (a: IncomingChequeCursor, b: IncomingChequeCursor) => a.due_on > b.due_on ||
  (a.due_on === b.due_on && a.id > b.id);

export function parseIncomingChequePage(payload: unknown, branchId: string, cursor: IncomingChequeCursor | null = null): IncomingChequePage | null {
  if (!branchId || !isRecord(payload) || payload.branch_id !== branchId ||
      typeof payload.has_more !== 'boolean' || !Array.isArray(payload.rows) || payload.rows.length > INCOMING_CHEQUE_PAGE_SIZE ||
      (payload.has_more && payload.rows.length !== INCOMING_CHEQUE_PAGE_SIZE) ||
      (!payload.has_more && payload.next_cursor !== null)) return null;
  const ids = new Set<string>();
  const rows: IncomingChequeRow[] = [];
  let previous = cursor;
  for (const row of payload.rows) {
    if (!isRecord(row) || !uuid(row.id) || ids.has(row.id) || row.branch_id !== branchId ||
      !text(row.instrument_number) || !text(row.invoice_number) || !text(row.customer_name) ||
      typeof row.amount !== 'string' || !/^\d{1,12}\.\d{2}$/.test(row.amount) || Number(row.amount) <= 0 ||
      !day(row.issued_on) || !day(row.due_on) || row.due_on < row.issued_on ||
      (row.state !== 'pending' && row.state !== 'cleared' && row.state !== 'returned') ||
      typeof row.overdue !== 'boolean' || (row.overdue && row.state !== 'pending')) return null;
    const key = { due_on: row.due_on, id: row.id };
    if (previous && !after(key, previous)) return null;
    previous = key;
    ids.add(row.id);
    rows.push({ id: row.id, branch_id: branchId, instrument_number: row.instrument_number,
      invoice_number: row.invoice_number, customer_name: row.customer_name, amount: row.amount,
      issued_on: row.issued_on, due_on: row.due_on, state: row.state, overdue: row.overdue });
  }
  if (payload.has_more && (!isRecord(payload.next_cursor) || !previous ||
      payload.next_cursor.due_on !== previous.due_on || payload.next_cursor.id !== previous.id)) return null;
  return { branch_id: branchId, has_more: payload.has_more, next_cursor: payload.has_more ? previous : null, rows };
}
