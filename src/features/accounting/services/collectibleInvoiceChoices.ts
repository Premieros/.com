export type CollectibleInvoiceCursor = { created_at: string; id: string };
export type CollectibleInvoiceChoice = CollectibleInvoiceCursor & {
  branch_id: string;
  party_id: string;
  invoice_number: string;
  native_paid: string;
  instrument_paid: string;
  open_amount: string;
};
export type CollectibleInvoicePage = {
  branch_id: string; party_id: string; rows: CollectibleInvoiceChoice[];
  has_more: boolean; next_cursor: CollectibleInvoiceCursor | null;
};
export type CollectibleInvoiceLoader = (branchId: string, partyId: string, cursor: CollectibleInvoiceCursor | null) => Promise<unknown>;
const PAGE_SIZE = 20;
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const amount = (v: unknown): v is string => typeof v === 'string' && /^\d{1,12}\.\d{2}$/.test(v);
const stamp = (v: unknown): v is string => {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(v)) return false;
  const millis=v.slice(0,23)+'Z';
  const d=new Date(millis);
  return Number.isFinite(d.getTime()) && d.toISOString()===millis;
};
const after = (a:CollectibleInvoiceCursor,b:CollectibleInvoiceCursor) =>
  a.created_at>b.created_at || (a.created_at===b.created_at && a.id>b.id);

export function parseCollectibleInvoicePage(payload:unknown,branchId:string,partyId:string,cursor:CollectibleInvoiceCursor|null):CollectibleInvoicePage|null {
  if (!branchId || !partyId || !record(payload) || payload.branch_id!==branchId || payload.party_id!==partyId ||
      typeof payload.has_more!=='boolean' || !Array.isArray(payload.rows) || payload.rows.length>PAGE_SIZE ||
      (payload.has_more && payload.rows.length!==PAGE_SIZE) || (!payload.has_more && payload.next_cursor!==null)) return null;
  const rows:CollectibleInvoiceChoice[]=[];
  const visited=new Set<string>();
  let previous=cursor;
  for(const row of payload.rows) {
    if (!record(row) || row.branch_id!==branchId || row.party_id!==partyId || !uuid(row.id) ||
        visited.has(row.id) || !stamp(row.created_at) || typeof row.invoice_number!=='string' || !row.invoice_number.trim() ||
        !amount(row.native_paid) || !amount(row.instrument_paid) || !amount(row.open_amount) || Number(row.open_amount)<=0) return null;
    const key={id:row.id,created_at:row.created_at};
    if(previous && !after(key,previous)) return null;
    previous=key;visited.add(row.id);
    rows.push({...key,branch_id:branchId,party_id:partyId,invoice_number:row.invoice_number,native_paid:row.native_paid,
      instrument_paid:row.instrument_paid,open_amount:row.open_amount});
  }
  if(payload.has_more && (!record(payload.next_cursor) || !previous ||
      payload.next_cursor.id!==previous.id || payload.next_cursor.created_at!==previous.created_at)) return null;
  return {branch_id:branchId,party_id:partyId,rows,has_more:payload.has_more,next_cursor:payload.has_more?previous:null};
}
