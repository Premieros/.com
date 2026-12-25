import type { IncomingChequeRow } from './incomingChequeRead';
import type { CollectibleInvoiceChoice } from './collectibleInvoiceChoices';

export type LifecycleChoiceAction = 'clear' | 'return_cleared';
export type BankChoice = { id: string; branch_id: string; label: string };
export type StatementChoice = BankChoice & { statement_date: string; amount: string };
export type LifecycleChoice = BankChoice | StatementChoice;
export type LifecycleChoicePage = {
  branch_id: string; instrument_id: string; action: LifecycleChoiceAction;
  rows: LifecycleChoice[]; has_more: boolean; next_id: string | null;
};
export type LifecycleChoiceLoader = (branchId: string, instrumentId: string, action: LifecycleChoiceAction, afterId: string | null) => Promise<unknown>;
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v);
const record = (v: unknown): v is Record<string,unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const date = (v: unknown): v is string => {
  if(typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const parsed = new Date(v+'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0,10) === v;
};
const cents = (v: unknown): bigint | null => typeof v === 'string' && /^\d{1,12}\.\d{2}$/.test(v)
  ? BigInt(v.replace('.','')) : null;
const clean = (v: unknown, min: number, max: number): string | null => {
  if(typeof v !== 'string') return null;
  const value=v.trim();
  return value.length >= min && value.length <= max ? value : null;
};
const correctState=(row:IncomingChequeRow,action:LifecycleChoiceAction)=>
  action==='clear' ? row.state==='pending' : row.state==='cleared';

export function parseLifecycleChoicePage(payload:unknown,branchId:string,instrument:IncomingChequeRow,action:LifecycleChoiceAction,afterId:string|null):LifecycleChoicePage|null {
  const amount=cents(instrument.amount);
  if (!uuid(branchId) || !uuid(instrument.id) || instrument.branch_id!==branchId || !correctState(instrument,action) ||
      amount===null || amount<=0n || (afterId!==null && !uuid(afterId)) || !record(payload) ||
      payload.branch_id!==branchId || payload.instrument_id!==instrument.id || payload.action!==action ||
      typeof payload.has_more!=='boolean' || !Array.isArray(payload.rows) || payload.rows.length>20 ||
      (payload.has_more && payload.rows.length!==20) || (!payload.has_more && payload.next_id!==null)) return null;
  let prior=afterId;const rows:LifecycleChoice[]=[];
  for(const row of payload.rows) {
    if(!record(row) || !uuid(row.id) || row.branch_id!==branchId ||
        (prior!==null && row.id<=prior) || typeof row.label!=='string') return null;
    prior=row.id;
    if(action==='clear') {
      if(!row.label.trim() || row.statement_date!==undefined || row.amount!==undefined) return null;
      rows.push({id:row.id,branch_id:branchId,label:row.label});
    } else {
      if(!date(row.statement_date) || typeof row.amount!=='string' || !row.amount.startsWith('-') ||
        cents(row.amount.slice(1))!==amount) return null;
      rows.push({id:row.id,branch_id:branchId,label:row.label,statement_date:row.statement_date,amount:row.amount});
    }
  }
  if(payload.has_more && payload.next_id!==prior) return null;
  return {branch_id:branchId,instrument_id:instrument.id,action,has_more:payload.has_more,next_id:payload.has_more?prior:null,rows};
}

// Only a row already verified in the exact loaded page can form a payload.
// The native write gateway still revalidates period, permissions, current
// balance, state and ledger under transaction locks.
export function lifecyclePayload(branchId:string,instrument:IncomingChequeRow,action:LifecycleChoiceAction,selectedId:string,page:LifecycleChoicePage|null,reason?:string):Readonly<Record<string,unknown>>|null {
  if(!uuid(branchId) || !uuid(instrument.id) || instrument.branch_id!==branchId || !correctState(instrument,action) || !uuid(selectedId) ||
    !page || page.branch_id!==branchId || page.instrument_id!==instrument.id || page.action!==action) return null;
  const selected=page.rows.find(row=>row.id===selectedId && row.branch_id===branchId);
  if(!selected) return null;
  if(action==='clear') return 'statement_date' in selected ? null : {bank_id:selected.id};
  const why=clean(reason,3,250);
  return why && 'statement_date' in selected && cents(selected.amount.slice(1))===cents(instrument.amount)
    ? {statement_line_id:selected.id,reason:why} : null;
}

export function pendingReturnPayload(branchId:string,instrument:IncomingChequeRow,reason:string):Readonly<Record<string,unknown>>|null {
  const why=clean(reason,3,250);
  return uuid(branchId) && uuid(instrument.id) && instrument.branch_id===branchId && instrument.state==='pending' && why
    ? {reason:why} : null;
}

export function canonicalChequeMoney(value: string): string | null {
  // Accept ordinary typed whole/fractional amounts without floating-point
  // conversion or rounding. Reject exponent notation and extra precision.
  const match=value.trim().match(/^(\d{1,12})(?:\.(\d{1,2}))?$/);
  if(!match) return null;
  return match[1].replace(/^0+(?=\d)/,'')+'.'+(match[2]||'').padEnd(2,'0');
}

export function receiptPayload(branchId:string,customerId:string,invoice:CollectibleInvoiceChoice|null,fields:{number:string;amount:string;issued_on:string;due_on:string}):Readonly<Record<string,unknown>>|null {
  const number=clean(fields.number,1,80);
  const normalized=canonicalChequeMoney(fields.amount);
  const amount=cents(normalized), available=cents(invoice?.open_amount);
  if(!number || !uuid(branchId) || !uuid(customerId) || !invoice || !uuid(invoice.id) ||
      invoice.branch_id!==branchId || invoice.party_id!==customerId || amount===null || amount<=0n ||
      available===null || amount>available || !date(fields.issued_on) || !date(fields.due_on) || fields.due_on<fields.issued_on) return null;
  return {number,customer_id:customerId,sale_id:invoice.id,amount:normalized,issued_on:fields.issued_on,due_on:fields.due_on};
}
