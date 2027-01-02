// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
const fixture=vi.hoisted(()=>({rpc:vi.fn(),cost:vi.fn(),from:vi.fn(),range:vi.fn(),gte:vi.fn(),lt:vi.fn()}));
vi.mock('@/api',()=>({supabase:{rpc:fixture.rpc,from:fixture.from},costing:{getRawConsumptionCostBreakdown:fixture.cost}}));
import { fetchDayClosingReportServer, buildA4DayClosingReportHtml } from '@/features/trade/services/dayClosingReport';
import { fetchDayTreasuryFunding } from '@/features/trade/services/dayTreasuryFunding';
import { formatCurrency } from '@/lib/format';

const branchId='synthetic-branch', businessDate='2026-12-30';
const original=Object.freeze({
 success:true,branch_id:branchId,branch_name:'Fixture branch',business_date:businessDate,
 daily_close_status:'closed',snapshot:true,historical_reconciled:false,business_day_mode:'fixed_time',
 window_start:'2026-12-30T06:00:00Z',window_end:'2026-12-31T06:00:00Z',window_end_inclusive:false,
 gross_sales:0,discounts:0,taxes:0,returns:0,net_sales:0,expenses:0,cash_purchases:18000,
 net_after_expenses:0,net_after_expenses_and_cash_purchases:-18000,cash_sales:0,cash_expenses:0,cash_after_outflows:-18000,
 invoice_count:0,shift_count:1,payment_methods:[],shifts:[],sales_details:[],expense_details:[],cash_purchase_details:[],users:[],
});
const deposit={id:'fixture-deposit',branch_id:branchId,transaction_type:'deposit',reference_number:'DEPOSIT-FIXTURE',amount:'18546.80',created_at:'2026-12-30T15:20:00Z'};
beforeEach(()=>{
 vi.clearAllMocks();
 fixture.rpc.mockReset().mockResolvedValue({data:original,error:null});
 fixture.cost.mockReset().mockResolvedValue({data:[],error:null});
 fixture.range.mockReset().mockResolvedValue({data:[deposit],error:null});
 fixture.from.mockReset().mockImplementation(()=>{
  const q={select:()=>q,eq:()=>q,gte:(key:string,value:string)=>{fixture.gte(key,value);return q;},lt:(key:string,value:string)=>{fixture.lt(key,value);return q;},order:()=>q,range:fixture.range};
  return q;
 });
});
describe('day close original source and separately read treasury funding',()=>{
 it.each(['rpc error','transport throw','missing response','incomplete row'])('preserves the saved report and recorded deposits when supplemental raw costs fail (%s)',async(mode)=>{
  if(mode==='rpc error')fixture.cost.mockResolvedValueOnce({data:null,error:{message:'fixture raw cost dependency unavailable'}});
  if(mode==='transport throw')fixture.cost.mockRejectedValueOnce(new Error('fixture network failure'));
  if(mode==='missing response')fixture.cost.mockResolvedValueOnce({data:null,error:null});
  if(mode==='incomplete row')fixture.cost.mockResolvedValueOnce({data:[
   {raw_material_id:'fixture-raw',raw_material_name:'Fixture raw',unit_name:'kg',consumed_quantity:2,actual_quantity:2,estimated_quantity:0,actual_cost:1,estimated_cost:0,displayed_cost:1},
   {raw_material_id:'malformed',raw_material_name:'Incomplete raw',unit_name:'kg',consumed_quantity:null,actual_quantity:0,estimated_quantity:0,actual_cost:0,estimated_cost:0,displayed_cost:0},
  ],error:null});
  const savedBefore=JSON.stringify(original);
  const report=await fetchDayClosingReportServer(branchId,businessDate);
  expect(report).toMatchObject({branchId,businessDate,snapshot:true,dailyCloseStatus:'closed',cashAfterOutflows:-18000,netAfterExpensesAndCashPurchases:-18000,rawMaterialsStatus:'unavailable',rawMaterials:[]});
  expect(fixture.cost).toHaveBeenCalledWith({p_branch_id:branchId,p_from:original.window_start,p_to:original.window_end});
  const funding=await fetchDayTreasuryFunding(report,{current:()=>true});
  expect(funding).toEqual({status:'available',rows:[{reference:'DEPOSIT-FIXTURE',recordedAt:deposit.created_at,amount:'18546.80'}]});
  const html=buildA4DayClosingReportHtml(report,'EGP','en',funding);
  const parsed=new DOMParser().parseFromString(html,'text/html');
  const raw=parsed.querySelector('[data-day-raw-cost="unavailable"]');
  expect(raw?.textContent).toContain('Current raw issue cost view unavailable');
  expect(raw?.querySelector('table')).toBeNull();
  expect(parsed.querySelector('[data-day-treasury-funding="available"]')?.textContent).toContain('18546.80');
  expect(html).toContain(formatCurrency(-18000,'EGP','en'));
  expect(html).toContain('not part of the saved closing snapshot');
  expect(JSON.stringify(original)).toBe(savedBefore);
  expect(fixture.rpc).toHaveBeenCalledOnce();
  expect(fixture.rpc).toHaveBeenCalledWith('get_day_closing_report',{p_branch_id:branchId,p_day:businessDate});
 });
 it('distinguishes a verified empty raw-cost response from an unavailable response',async()=>{
  const report=await fetchDayClosingReportServer(branchId,businessDate);
  expect(report).toMatchObject({rawMaterialsStatus:'available',rawMaterials:[]});
  const html=buildA4DayClosingReportHtml(report,'EGP','en');
  expect(html).not.toContain('data-day-raw-cost="unavailable"');
  expect(html).toContain('No recorded gross raw issue rows in this current view');
 });
 it('keeps failed funding distinct from zero while independently retaining the original close',async()=>{
  fixture.cost.mockResolvedValueOnce({data:null,error:{message:'fixture cost unavailable'}});
  fixture.range.mockResolvedValueOnce({data:null,error:{message:'fixture funding unavailable'}});
  const report=await fetchDayClosingReportServer(branchId,businessDate);
  const funding=await fetchDayTreasuryFunding(report,{current:()=>true});
  expect(funding).toEqual({status:'unavailable'});
  const html=buildA4DayClosingReportHtml(report,'EGP','en',funding);
  const document=new DOMParser().parseFromString(html,'text/html');
  expect(document.querySelector('[data-day-treasury-funding="unavailable"]')?.textContent).toContain('no amount is assumed');
  expect(document.querySelector('[data-day-raw-cost="unavailable"]')?.textContent).toContain('No quantity or cost was assumed');
  expect(html).not.toContain('DEPOSIT-FIXTURE');
  expect(html).toContain(formatCurrency(-18000,'EGP','en'));
 });
 it('retains the existing half-open rule so a deposit at an adjacent fixed-time boundary is not attributed twice',async()=>{
  const boundary=original.window_end,nextEnd='2027-01-01T06:00:00Z';
  const movement={...deposit,reference_number:'BOUNDARY-FIXTURE',created_at:boundary};
  fixture.range.mockResolvedValueOnce({data:[],error:null}).mockResolvedValueOnce({data:[movement],error:null});
  const before=await fetchDayTreasuryFunding({branchId,windowStart:original.window_start,windowEnd:boundary},{current:()=>true});
  const after=await fetchDayTreasuryFunding({branchId,windowStart:boundary,windowEnd:nextEnd},{current:()=>true});
  expect(before).toEqual({status:'available',rows:[]});
  expect(after).toMatchObject({status:'available',rows:[{reference:'BOUNDARY-FIXTURE'}]});
  expect(fixture.gte.mock.calls).toEqual([['created_at',original.window_start],['created_at',boundary]]);
  expect(fixture.lt.mock.calls).toEqual([['created_at',boundary],['created_at',nextEnd]]);
 });
 it('does not fabricate an original closing or read costs when the authoritative report itself fails',async()=>{
  fixture.rpc.mockResolvedValue({data:null,error:{message:'fixture saved close unavailable'}});
  await expect(fetchDayClosingReportServer(branchId,businessDate)).rejects.toThrow('fixture saved close unavailable');
  expect(fixture.cost).not.toHaveBeenCalled();
  expect(fixture.from).not.toHaveBeenCalled();
 });
});
