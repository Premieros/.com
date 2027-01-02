import { beforeEach, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({read:vi.fn(),select:vi.fn(),eq:vi.fn(),gte:vi.fn(),lt:vi.fn(),order:vi.fn(),range:vi.fn()}));
vi.mock('@/api',()=>({supabase:{from:(table:string)=>{
 m.read(table);const q={select:(columns:string)=>{m.select(columns);return q;},eq:(key:string,value:string)=>{m.eq(key,value);return q;},gte:(key:string,value:string)=>{m.gte(key,value);return q;},lt:(key:string,value:string)=>{m.lt(key,value);return q;},order:(key:string)=>{m.order(key);return q;},range:m.range};return q;
}},costing:{}}));
import { fetchDayTreasuryFunding, dayTreasuryFundingHtml } from '@/features/trade/services/dayTreasuryFunding';
import { buildA4DayClosingReportHtml, type DayClosingReport } from '@/features/trade/services/dayClosingReport';
import { formatCurrency } from '@/lib/format';
const window={branchId:'branch-a',windowStart:'2026-12-30T06:00:00Z',windowEnd:'2026-12-31T06:00:00Z'};
const deposit={id:'dep',branch_id:'branch-a',transaction_type:'deposit',reference_number:'DEP-1',amount:'18546.80',created_at:'2026-12-30T15:20:00Z'};
const report:DayClosingReport={...window,branchName:'Fixture branch',businessDate:'2026-12-30',dailyCloseStatus:'closed',snapshot:true,historicalReconciled:false,snapshotCashExpenses:0,snapshotCashAfterOutflows:0,reconciliationCashExpenseDelta:0,reconciliationCashAfterDelta:0,businessDayMode:'fixed_time',grossSales:0,discounts:0,taxes:0,returns:0,netSales:0,expenses:0,cashPurchases:18000,netAfterExpenses:0,netAfterExpensesAndCashPurchases:-18000,cashSales:0,cashExpenses:0,cashAfterOutflows:-18000,invoiceCount:0,shiftCount:0,paymentMethods:[],shifts:[],salesDetails:[],expenseDetails:[],cashPurchaseDetails:[],users:[],rawMaterials:[]};
beforeEach(()=>{vi.clearAllMocks();m.range.mockReset().mockResolvedValue({data:[deposit],error:null});});
it('reads exact recorded deposit scope and prints separately without altering original negative net or saved snapshot',async()=>{
 const funding=await fetchDayTreasuryFunding(window,{current:()=>true});
 expect(m.read).toHaveBeenCalledWith('treasury_transactions');
 expect(m.eq.mock.calls).toEqual([['branch_id','branch-a'],['transaction_type','deposit']]);
 expect(m.gte).toHaveBeenCalledWith('created_at',window.windowStart);
 expect(m.lt).toHaveBeenCalledWith('created_at',window.windowEnd);
 expect(m.order.mock.calls).toEqual([['created_at'],['id']]);
 expect(funding).toEqual({status:'available',rows:[{reference:'DEP-1',recordedAt:deposit.created_at,amount:'18546.80'}]});
 const before=buildA4DayClosingReportHtml(report,'EGP','en');
 const after=buildA4DayClosingReportHtml(report,'EGP','en',funding);
 const appendix=dayTreasuryFundingHtml(funding,'en');
 expect(after.replace(appendix,'')).toBe(before);
 expect(after).toContain(`<tr><td>Net operating cash (before treasury funding)</td><td class="num strong">${formatCurrency(-18000,'EGP','en')}</td></tr>`);
 const arabic=buildA4DayClosingReportHtml(report,'EGP','ar',funding);
 expect(arabic).toContain(`<tr><td>صافي الكاش التشغيلي (قبل تمويل الخزينة)</td><td class="num strong">${formatCurrency(-18000,'EGP','ar')}</td></tr>`);
 expect(arabic).toContain('إيداعات الخزينة المسجلة — بيان منفصل');
 expect(appendix).toContain('18546.80');
 expect(appendix).toContain('not sales, revenue or shift drawer cash');
 expect(appendix).toContain('not part of the saved closing snapshot');
 expect(report.cashAfterOutflows).toBe(-18000);
});
it('does not request unverified windows or restricted history, and never presents inferred zero',async()=>{
 expect(await fetchDayTreasuryFunding({...window,windowEnd:''},{current:()=>true})).toEqual({status:'unavailable'});
 expect(await fetchDayTreasuryFunding(window,{current:()=>false})).toEqual({status:'unavailable'});
 expect(await fetchDayTreasuryFunding(window,{current:()=>true,historyMinIso:'2026-12-30T07:00:00Z'})).toEqual({status:'history-limited'});
 expect(m.read).not.toHaveBeenCalled();
 expect(dayTreasuryFundingHtml({status:'unavailable'},'en')).toContain('no amount is assumed');
 expect(dayTreasuryFundingHtml(undefined,'en')).toBe('');
});
it('rejects other-branch, wrong type, out-of-window and ambiguous failed responses instead of partial disclosure',async()=>{
 for(const malformed of [{...deposit,branch_id:'branch-b'},{...deposit,transaction_type:'transfer'},{...deposit,created_at:window.windowEnd},{...deposit,amount:null}]){
  m.range.mockResolvedValueOnce({data:[deposit,{...malformed,id:'other'}],error:null});
  expect(await fetchDayTreasuryFunding(window,{current:()=>true})).toEqual({status:'unavailable'});
 }
 m.range.mockResolvedValueOnce({data:[deposit],error:{message:'denied'}});
 expect(await fetchDayTreasuryFunding(window,{current:()=>true})).toEqual({status:'unavailable'});
});
it('retires delayed evidence if the current report scope changes and paginates complete visible deposits',async()=>{
 let current=true,finish!:(value:unknown)=>void;
 m.range.mockReturnValueOnce(new Promise(resolve=>{finish=resolve;}));
 const pending=fetchDayTreasuryFunding(window,{current:()=>current});current=false;finish({data:[deposit],error:null});
 expect(await pending).toEqual({status:'unavailable'});
 current=true;
 m.range.mockResolvedValueOnce({data:Array.from({length:100},(_,i)=>({...deposit,id:'dep-'+i,reference_number:'DEP-'+i})),error:null})
 .mockResolvedValueOnce({data:[deposit],error:null});
 const result=await fetchDayTreasuryFunding(window,{current:()=>current});
 expect(result.status==='available'&&result.rows.length).toBe(101);
 expect(m.range.mock.calls.slice(-2)).toEqual([[0,99],[100,199]]);
});

it('caps the appendix at 1000 records plus one sentinel and refuses partial display when exceeded',async()=>{
 const page=(offset:number)=>Array.from({length:100},(_,i)=>({...deposit,id:'cap-'+(offset+i),reference_number:'CAP-'+(offset+i)}));
 m.range.mockImplementation((start:number)=>Promise.resolve({data:start===1000?[]:page(start),error:null}));
 const exact=await fetchDayTreasuryFunding(window,{current:()=>true});
 expect(exact.status==='available'&&exact.rows.length).toBe(1000);
 expect(m.range).toHaveBeenCalledTimes(11);
 expect(m.range).toHaveBeenLastCalledWith(1000,1000);
 m.range.mockClear();
 m.range.mockImplementation((start:number)=>Promise.resolve({data:start===1000?[{...deposit,id:'overflow',reference_number:'OVERFLOW'}]:page(start),error:null}));
 const overflow=await fetchDayTreasuryFunding(window,{current:()=>true});
 expect(overflow).toEqual({status:'truncated'});
 expect(m.range).toHaveBeenCalledTimes(11);
 expect(m.range).toHaveBeenLastCalledWith(1000,1000);
 const html=dayTreasuryFundingHtml(overflow,'en');
 expect(html).toContain('partial amounts are not displayed');
 expect(html).not.toContain('CAP-');
 expect(html).not.toContain('18546.80');
});
