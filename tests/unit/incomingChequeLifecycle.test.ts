import {describe,expect,it} from 'vitest';
import {canonicalChequeMoney,parseLifecycleChoicePage,lifecyclePayload,pendingReturnPayload,receiptPayload} from '@/features/accounting/services/incomingChequeLifecycle';
import type { IncomingChequeRow } from '@/features/accounting/services/incomingChequeRead';
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const branch=id(1),instrumentId=id(2),other=id(3),customer=id(4);
const row:IncomingChequeRow={id:instrumentId, branch_id:branch, instrument_number:'TEST',invoice_number:'TEST-INVOICE',
  customer_name:'Synthetic',amount:'70.00',issued_on:'2026-12-21',due_on:'2026-12-22',state:'pending',overdue:true};
const cleared={...row,state:'cleared' as const};
const bank={id:id(10),branch_id:branch,label:'Synthetic Bank'};
const bankPage={branch_id:branch,instrument_id:instrumentId,action:'clear',has_more:false,next_id:null,rows:[bank]};
const statement={id:id(11),branch_id:branch,label:'Synthetic bank debit',statement_date:'2026-12-22',amount:'-70.00'};
const statementPage={...bankPage,action:'return_cleared',rows:[statement]};
describe('incoming cheque validated lifecycle choices and payloads',()=>{
  it('accepts bank choices only for the exact active branch, pending instrument and selected listed bank',()=>{
    const parsed=parseLifecycleChoicePage(bankPage,branch,row,'clear',null);
    expect(lifecyclePayload(branch,row,'clear',bank.id,parsed)).toEqual({bank_id:bank.id});
    expect(lifecyclePayload(branch,row,'clear',other,parsed)).toBeNull();
    expect(lifecyclePayload(branch,cleared,'clear',bank.id,parsed)).toBeNull();
    expect(parseLifecycleChoicePage({...bankPage,branch_id:other},branch,row,'clear',null)).toBeNull();
    expect(parseLifecycleChoicePage({...bankPage,instrument_id:other},branch,row,'clear',null)).toBeNull();
    expect(parseLifecycleChoicePage({...bankPage,rows:[{...bank,branch_id:other}]},branch,row,'clear',null)).toBeNull();
  });
  it('checks 20 unique ordered rows, strict cursor and unchanged scope',()=>{
    const rows=Array.from({length:20},(_,i)=>({...bank,id:id(20+i)}));
    const page={...bankPage,rows,has_more:true,next_id:rows[19].id};
    expect(parseLifecycleChoicePage(page,branch,row,'clear',null)?.next_id).toBe(rows[19].id);
    expect(parseLifecycleChoicePage({...page,next_id:rows[0].id},branch,row,'clear',null)).toBeNull();
    expect(parseLifecycleChoicePage({...page,rows:[...rows].reverse()},branch,row,'clear',null)).toBeNull();
    expect(parseLifecycleChoicePage({...page,rows:[...rows.slice(0,19),rows[18]]},branch,row,'clear',null)).toBeNull();
    expect(parseLifecycleChoicePage(page,branch,row,'clear',rows[19].id)).toBeNull();
    expect(parseLifecycleChoicePage({...bankPage,rows:[{...bank,id:id(40)}]},branch,row,'clear',rows[19].id)?.rows).toHaveLength(1);
  });
  it('requires the exact negative amount and statement evidence for a cleared cheque return',()=>{
    const parsed=parseLifecycleChoicePage(statementPage,branch,cleared,'return_cleared',null);
    expect(lifecyclePayload(branch,cleared,'return_cleared',statement.id,parsed,' bank return ')).toEqual({statement_line_id:statement.id,reason:'bank return'});
    expect(lifecyclePayload(branch,cleared,'return_cleared',statement.id,parsed,'x')).toBeNull();
    expect(lifecyclePayload(branch,cleared,'return_cleared',bank.id,parsed,'return')).toBeNull();
    expect(parseLifecycleChoicePage({...statementPage,rows:[{...statement,amount:'-69.99'}]},branch,cleared,'return_cleared',null)).toBeNull();
    expect(parseLifecycleChoicePage({...statementPage,rows:[{...statement,amount:'70.00'}]},branch,cleared,'return_cleared',null)).toBeNull();
    expect(parseLifecycleChoicePage({...statementPage,rows:[{...statement,statement_date:'2026-02-31'}]},branch,cleared,'return_cleared',null)).toBeNull();
    expect(parseLifecycleChoicePage(statementPage,branch,row,'return_cleared',null)).toBeNull();
  });
  it('pending return requires correct state, scope and reason, never a bank choice',()=>{
    expect(pendingReturnPayload(branch,row,'returned')).toEqual({reason:'returned'});
    expect(pendingReturnPayload(branch,cleared,'returned')).toBeNull();
    expect(pendingReturnPayload(other,row,'returned')).toBeNull();
    expect(pendingReturnPayload(branch,row,' ')).toBeNull();
  });
  it('receipt uses the exact customer/branch permitted invoice and integer cents without rounding',()=>{
    const invoice={id:id(12),branch_id:branch,party_id:customer,created_at:'2026-12-21T12:00:00.000000Z',
      invoice_number:'INV',native_paid:'30.00',instrument_paid:'20.00',open_amount:'50.00'};
    const fields={number:' 000123 ',amount:'12.5',issued_on:'2026-12-21',due_on:'2026-12-22'};
    expect(receiptPayload(branch,customer,invoice,fields)).toEqual({number:'000123',customer_id:customer,sale_id:invoice.id,amount:'12.50',issued_on:'2026-12-21',due_on:'2026-12-22'});
    expect(receiptPayload(branch,customer,invoice,{...fields,amount:'50.01'})).toBeNull();
    expect(receiptPayload(branch,other,invoice,fields)).toBeNull();
    expect(receiptPayload(other,customer,invoice,fields)).toBeNull();
    expect(receiptPayload(branch,customer,invoice,{...fields,due_on:'2026-12-20'})).toBeNull();
    expect(receiptPayload(branch,customer,invoice,{...fields,issued_on:'2026-02-30'})).toBeNull();
    for(const invalid of ['0','1.005','Infinity','1e1','-5','1000000000000']) expect(receiptPayload(branch,customer,invoice,{...fields,amount:invalid})).toBeNull();
    expect(canonicalChequeMoney(' 0001.2 ')).toBe('1.20');
  });
});
