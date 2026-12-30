import { describe,expect,it,vi } from 'vitest';
vi.mock('@/api',()=>({supabase:{},shifts:{},costing:{}}));
import { mapRecordedShiftReturns } from '@/features/trade/services/shiftClosingFinancials';
const base={operation_id:'refund-1',amount:20,payment_method:'cash',created_by_name:'CI operator',created_at:'2026-12-30T07:00:00Z',reference_type:'refund',reference_id:'original'};
describe('recorded shift refunds independent of invoice summary',()=>{
  it('uses real current-shift refund even when original invoice belongs to another shift and summary reports zero',()=>{
    const mapped=mapRecordedShiftReturns([base],new Map(),0);
    expect(mapped.recordedReturnDetails).toEqual([{operationId:'refund-1',amount:20,paymentMethod:'cash',createdByName:'CI operator',createdAt:base.created_at,invoiceNumber:undefined}]);
    expect(mapped.recordedReturnsIncomplete).toBe(false);
  });
  it('preserves each tender once, matches only exact reference, and flags duplicate/invalid amounts',()=>{
    const mapped=mapRecordedShiftReturns([base,{...base,operation_id:'refund-2',amount:'2.80',payment_method:'card'},base,{...base,operation_id:'bad',amount:null}],new Map([['original','POS-1']]),0);
    expect(mapped.recordedReturnDetails.map(r=>[r.operationId,r.amount,r.invoiceNumber])).toEqual([['refund-1',20,'POS-1'],['refund-2',2.8,'POS-1']]);
    expect(mapped.recordedReturnsIncomplete).toBe(true);
  });
  it('does not fabricate a zero amount or a return when operation details are unavailable',()=>{
    expect(mapRecordedShiftReturns(undefined,new Map(),20)).toEqual({recordedReturnDetails:[],recordedReturnsIncomplete:true});
    expect(mapRecordedShiftReturns([{...base,amount:' '},{...base,operation_id:'negative',amount:-20}],new Map(),0)).toEqual({recordedReturnDetails:[],recordedReturnsIncomplete:true});
  });
});
