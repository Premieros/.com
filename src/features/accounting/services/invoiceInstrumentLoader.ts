import { useEffect, useState } from 'react';
import type { InvoiceInstrumentRead, InvoiceInstrumentReadScope } from '@/features/accounting/components/InvoiceInstrumentReadPanel';

type Scope = Pick<InvoiceInstrumentReadScope, 'side' | 'branchId' | 'partyId' | 'invoiceId'>;
type Adapter = (args: { p_side: 'ar' | 'ap'; p_branch: string; p_party: string; p_invoice: string }) =>
  Promise<{ data: unknown; error: unknown }>;

export type InvoiceInstrumentLoader = (scope: Scope) => Promise<InvoiceInstrumentRead[]>;

/** Caller authorizes/injects a session-bound RPC; no default client or hosted request. */
export function createInvoiceInstrumentLoader(call: Adapter): InvoiceInstrumentLoader {
  return async scope => {
    try {
      const {data,error} = await call({p_side:scope.side,p_branch:scope.branchId,p_party:scope.partyId,p_invoice:scope.invoiceId});
      if (error || !Array.isArray(data)) return [];
      const rows: InvoiceInstrumentRead[] = [];
      const seen=new Set<string>();
      for (const x of data) {
        if (!x || typeof x.id!=='string' || !x.id || seen.has(x.id)
          || x.side!==scope.side || x.branch_id!==scope.branchId || x.party_id!==scope.partyId || x.invoice_id!==scope.invoiceId
          || !['pending','cleared','paid','returned'].includes(x.instrument_state)) return [];
        const n=typeof x.amount_cents === 'string' && /^[1-9][0-9]*$/.test(x.amount_cents) ? Number(x.amount_cents) : x.amount_cents;
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n<=0) return [];
        seen.add(x.id);
        rows.push({...scope,id:x.id,instrumentState:x.instrument_state,amountCents:n});
      }
      return rows;
    } catch { return []; }
  };
}

export function useInvoiceInstrumentRows(loader: InvoiceInstrumentLoader | undefined, scope: Scope | null) {
  const { side, branchId, partyId, invoiceId } = scope ?? {};
  const key = JSON.stringify([side,branchId,partyId,invoiceId]);
  const [load,setLoad]=useState<{key:string; loader: InvoiceInstrumentLoader; rows:InvoiceInstrumentRead[]} | null>(null);
  useEffect(() => {
    if (!loader || !side || !branchId || !partyId || !invoiceId) return;
    let active=true;
    void loader({side,branchId,partyId,invoiceId}).then(rows=>{
      if (active) setLoad({key,loader,rows});
    }).catch(()=>{ if (active) setLoad({key,loader,rows:[]}); });
    return ()=>{active=false;};
  },[key,loader,side,branchId,partyId,invoiceId]);
  return load?.key===key && load.loader===loader ? load.rows : [];
}
