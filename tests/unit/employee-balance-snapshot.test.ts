import { describe, expect, it } from 'vitest';
import { employeeBalanceIndex, matchEmployeeBalances } from '@/features/accounting/lib/employeeBalanceSnapshot';
const balance=(id:string, n:number|string=0)=>({customer_id:id,open_amount:n,bucket_0_30:n,bucket_31_60:0,bucket_61_90:0,bucket_90_plus:0});
describe('confirmed employee balances',()=>{
  it('allows actual explicit zero and decimal values',()=>{
    expect(matchEmployeeBalances([{id:'A'},{id:'B'}],[balance('B','5.75'),balance('A')]).map(r=>r.open_amount)).toEqual([0,5.75]);
    expect(matchEmployeeBalances([],[])).toEqual([]);
  });
  it('rejects incomplete, foreign or duplicate identities instead of inventing zero',()=>{
    for(const rows of [[],[balance('B')],[balance('A'),balance('A')],[balance('A'),balance('B')]]) {
      expect(()=>matchEmployeeBalances([{id:'A'}],rows)).toThrow();
    }
    expect(()=>matchEmployeeBalances([{id:'A'},{id:'A'}],[balance('A')])).toThrow();
  });
  it('rejects invalid amounts including null, missing, empty or negative',()=>{
    for(const n of [null,undefined,'',false,-1,Infinity,NaN,'NaN','  ']) {
      expect(()=>employeeBalanceIndex([{...balance('A'),open_amount:n}])).toThrow();
    }
    expect(()=>employeeBalanceIndex(null)).toThrow();
  });
});
