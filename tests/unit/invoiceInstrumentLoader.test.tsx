// @vitest-environment jsdom
import { renderHook, act } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createInvoiceInstrumentLoader, useInvoiceInstrumentRows } from '@/features/accounting/services/invoiceInstrumentLoader';
const scope={ side:'ar' as const,branchId:'b',partyId:'p',invoiceId:'i' };
const row={ side:'ar',branch_id:'b',party_id:'p',invoice_id:'i',id:'r',amount_cents:'2500',instrument_state:'pending' };
it('binds exact scope parameters and converts the actual SQL row shape',async()=>{
 const call=vi.fn().mockResolvedValue({data:[row],error:null});
 expect(await createInvoiceInstrumentLoader(call)(scope)).toEqual([{...scope,id:'r',amountCents:2500,instrumentState:'pending'}]);
 expect(call).toHaveBeenCalledExactlyOnceWith({p_side:'ar',p_branch:'b',p_party:'p',p_invoice:'i'});
});
it('fails closed on unavailable RPC or a payload with mismatched, duplicate, or inexact rows',async()=>{
 for (const response of [{data:null,error:{code:'42883'}},{data:[row,row],error:null},{data:[{...row,party_id:'other'}],error:null},{data:[{...row,amount_cents:'9007199254740999'}],error:null}]){
   expect(await createInvoiceInstrumentLoader(async()=>response)(scope)).toEqual([]);
 }
});
it('does not expose a late response after changing selected invoices or disabling the optional loader',async()=>{
 let resolve!: (v: {data:unknown;error:unknown})=>void;
 const call=vi.fn(()=>new Promise<{data:unknown;error:unknown}>(r=>{resolve=r;}));
 const loader=createInvoiceInstrumentLoader(call);
 const {result,rerender}=renderHook(({id,enabled}:{id:string;enabled:boolean})=>useInvoiceInstrumentRows(enabled?loader:undefined,{...scope,invoiceId:id}),{initialProps:{id:'i',enabled:true}});
 rerender({id:'other',enabled:false});
 await act(async()=>{resolve({data:[row],error:null});});
 expect(result.current).toEqual([]);
 expect(call).toHaveBeenCalledTimes(1);
});
