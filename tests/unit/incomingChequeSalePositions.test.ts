import {expect,it,vi} from 'vitest';
import {loadSaleChequePositions,parseSaleChequePositions} from '@/features/trade/services/incomingChequeSalePositions';
const id=(n:number)=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
const branch=id(1),sale={id:id(2),branch_id:branch,total:200,paid_amount:20,refunded_amount:10};
const row={id:sale.id,branch_id:branch,total:'200.00',native_paid:'20.00',refunded:'10.00',instrument_paid:'100.00',effective_paid:'120.00',open_amount:'70.00'};
const page={branch_id:branch,position_date:'2026-12-23',rows:[row]};
it('keeps native tender separate from allocated cheque and validates exact current position',()=>{
  expect(parseSaleChequePositions(page,branch,[sale])).toEqual(([{id:sale.id,branch_id:branch,position_date:'2026-12-23',total:200,native_paid:20,refunded:10,instrument_paid:100,effective_paid:120,open_amount:70}]));
  expect(parseSaleChequePositions(page,branch,[{...sale,paid_amount:21}])).toBeNull();
  for(const r of [{...row,branch_id:id(9)},{...row,effective_paid:'20.00'},{...row,open_amount:'0.00'}])
    expect(parseSaleChequePositions({...page,rows:[r]},branch,[sale])).toBeNull();
  expect(parseSaleChequePositions({...page,rows:[]},branch,[sale])).toBeNull();
});
it('bounds scope and batches without a per-invoice fetch',async()=>{
  const sales=Array.from({length:21},(_,i)=>({...sale,id:id(i+2)}));
  const load=vi.fn(async(b:string,ids:readonly string[])=>({...page,branch_id:b,rows:[...ids].sort().map(i=>({...row,id:i,branch_id:b}))}));
  expect((await loadSaleChequePositions(load,sales,new Set([branch]))).size).toBe(21);
  expect(load.mock.calls.map(c=>c[1].length)).toEqual([20,1]);
  await expect(loadSaleChequePositions(load,[sale],new Set())).rejects.toThrow('SALE_POSITION_SCOPE_CHANGED');
  expect(load).toHaveBeenCalledTimes(2);
});
