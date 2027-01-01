// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
const m=vi.hoisted(()=>({shift:vi.fn(),day:vi.fn(),rpc:vi.fn(),from:vi.fn(),cost:vi.fn(),tenders:vi.fn()}));
vi.mock('@/api',()=>({supabase:{rpc:m.rpc,from:m.from},shifts:{getSaleTenders:m.tenders},
  costing:{getShiftRawNetConsumption:m.cost,getRawConsumptionCostBreakdown:m.cost}}));
import { fetchShiftClosingReportServer, mapRecordedShiftMovementSummary } from '@/features/trade/services/shiftClosingFinancials';
import { buildThermalZReportText, buildThermalZReportHtml, buildA4ZReportHtml } from '@/features/trade/services/shiftClosingReport';
import { fetchDayClosingReportServer, buildA4DayClosingReportHtml } from '@/features/trade/services/dayClosingReport';
import { parseRecordedTestSaleAdjustments, verifyRecordedTestSaleDayTotals } from '@/features/trade/services/testSaleAdjustmentPresentation';

const sourceSale='00000000-0000-4000-8000-000000000101', invoice='CI-TEST-RECEIPT';
const when='2026-12-30T09:00:00Z';
const event={event_type:'test_neutralization',event_id:'00000000-0000-4000-8000-000000000102',sale_id:sourceSale,
  signed_cash:-2.8,signed_revenue:-2.46,signed_vat:-0.34,occurred_at:when,actor_id:'synthetic-operator'};
const legacyMovement={source:'recorded_shift_operations',missing_sale_sources:0,missing_refund_amounts:0,sale_count:1,
  original_sale_subtotal:20,original_sale_discount:0,original_sale_tax:2.8,original_sale_total:22.8,
  recorded_refund_amount:20,recorded_net_movement:2.8,refund_operation_count:1};
const adjustedMovement={...legacyMovement,recorded_net_movement_before_test_adjustments:2.8,recorded_net_movement:0,
  signed_test_cash_adjustment:-2.8,test_adjustments:[event]};
const sale={sale_id:sourceSale,invoice_number:invoice,user_id:'synthetic-user',user_name:'Synthetic operator',
  subtotal:20,discount_amount:0,tax_amount:2.8,total:22.8,paid_amount:22.8,refunded_amount:20,payment_method:'cash',order_type:'takeaway',created_at:when};
const shift=(movement:unknown=adjustedMovement)=>({success:true,branch_id:'synthetic-branch',branch_name:'CI Branch',
  cashier_name:'CI operator',opened_at:'2026-12-30T07:00:00Z',closed_at:'2026-12-30T10:00:00Z',
  opening_amount:0,expected_cash:0,actual_cash:0,difference:0,invoice_count:1,gross_sales:20,discounts:0,taxes:2.8,returns:20,
  net_sales:2.8,net_revenue:2.8,recorded_movement_summary:movement,payment_methods:[{method:'cash',count:1,total:2.8}],
  sales_details:[sale],return_details:[{operation_id:'synthetic-refund',amount:20,payment_method:'cash',reference_type:'refund',reference_id:sourceSale,created_at:when,created_by_name:'CI operator'}]});
const day=(include=true)=>({success:true,branch_id:'synthetic-branch',branch_name:'CI Branch',business_date:'2026-12-30',
  daily_close_status:'closed',snapshot:true,business_day_mode:'fixed_time',window_start:'2026-12-30T00:00:00Z',window_end:'2026-12-30T22:00:00Z',
  gross_sales:20,discounts:0,taxes:2.8,returns:20,net_sales:include?0:2.8,expenses:0,cash_purchases:0,
  net_after_expenses:include?0:2.8,net_after_expenses_and_cash_purchases:include?0:2.8,cash_sales:include?0:2.8,cash_expenses:0,cash_after_outflows:include?0:2.8,
  invoice_count:1,shift_count:1,sales_details:[sale],
  ...(include?{test_adjustments:[event],signed_test_cash_adjustment:-2.8,recorded_cash_before_test_adjustments:2.8,recorded_net_before_test_adjustments:2.8}:{})});
const evidence=(value:unknown)=>parseRecordedTestSaleAdjustments(value,new Map([[sourceSale,invoice]]));
const doc=(html:string)=>new DOMParser().parseFromString(html,'text/html');
beforeEach(()=>{
  m.shift.mockReset();m.day.mockReset();m.rpc.mockReset();m.from.mockReset();m.cost.mockReset();m.tenders.mockReset();
  m.rpc.mockImplementation(async(name:string)=>name==='get_shift_closing_report'?m.shift():m.day());
  m.from.mockImplementation(()=>{const q={select:()=>q,in:()=>q,eq:()=>q,gte:()=>q,lte:()=>q,order:()=>q,
    then:(resolve:(x:unknown)=>unknown)=>Promise.resolve({data:[],error:null}).then(resolve)};return q;});
  m.cost.mockResolvedValue({data:[],error:null});m.tenders.mockResolvedValue({data:{success:true,sales:[]},error:null});
});
describe('recorded test sale adjustment read-only presentation',()=>{
  it('accepts exactly the native adjusted movement, keeps legacy and negative movement semantics',()=>{
    expect(mapRecordedShiftMovementSummary(legacyMovement)?.netSales).toBe(2.8);
    expect(mapRecordedShiftMovementSummary(adjustedMovement)).toMatchObject({saleTotal:22.8,returns:20,originalTax:2.8,netSales:0});
    expect(mapRecordedShiftMovementSummary({...adjustedMovement,recorded_refund_amount:25,recorded_net_movement_before_test_adjustments:-2.2,recorded_net_movement:-5})?.netSales).toBe(-5);
    expect(mapRecordedShiftMovementSummary({...adjustedMovement,recorded_net_movement:1})).toBeNull();
    expect(mapRecordedShiftMovementSummary({...adjustedMovement,recorded_net_movement_before_test_adjustments:3})).toBeNull();
    expect(mapRecordedShiftMovementSummary({...legacyMovement,recorded_net_movement:0})).toBeNull();
    expect(evidence(legacyMovement)).toBeUndefined();
    for(const malformed of [{...adjustedMovement,test_adjustments:[event,event]},
      {...adjustedMovement,signed_test_cash_adjustment:-9},{...adjustedMovement,test_adjustments:[{...event,signed_vat:null}]},
      {...adjustedMovement,test_adjustments:[{...event,event_type:'refund'}]},{...adjustedMovement,test_adjustments:undefined}]){
      expect(evidence(malformed)).toEqual({status:'unavailable'});
      expect(mapRecordedShiftMovementSummary(malformed)).toBeNull();
    }
  });
  it.each(['ar','en'] as const)('uses actual reader and all shift/day renderers, with old snapshot untouched (%s)',async(lang)=>{
    m.shift.mockResolvedValue({data:shift(),error:null});m.day.mockResolvedValue({data:day(),error:null});
    const summary=await fetchShiftClosingReportServer('synthetic-shift');
    const report=await fetchDayClosingReportServer('synthetic-branch','2026-12-30');
    expect(summary).toMatchObject({netSales:0,expectedAmount:0,actualAmount:0,returns:20,totalTaxes:2.8,recordedCorrectedTotalsUnavailable:false});
    expect(summary.salesDetails?.[0]).toMatchObject({invoiceNumber:invoice,total:22.8,refundedAmount:20});
    expect(summary.recordedTestSaleAdjustments).toEqual(evidence(adjustedMovement));
    expect(report).toMatchObject({snapshot:true,netSales:0,cashSales:0,cashAfterOutflows:0,returns:20,taxes:2.8,recordedCorrectedTotalsUnavailable:false});
    expect(report.recordedTestSaleAdjustments).toEqual(summary.recordedTestSaleAdjustments);
    const text=buildThermalZReportText(summary,'EGP',lang);
    const label=lang==='ar'?'تصحيح فاتورة اختبار مسجل':'Recorded test receipt correction';
    expect(text).toContain(label);expect(text).toContain('-2.8 EGP');expect(text).toContain('-2.46 EGP');expect(text).toContain('-0.34 EGP');
    for(const html of [buildThermalZReportHtml(summary,'EGP',lang),buildA4ZReportHtml(summary,'EGP',lang),buildA4DayClosingReportHtml(report,'EGP',lang)]){
      const section=doc(html).querySelector('[data-recorded-test-adjustment="recorded"]');
      expect(section?.textContent).toContain(label);expect(section?.textContent).toContain(invoice);
      expect(section?.textContent).toContain('-2.80');expect(section?.textContent).toContain('-2.46');expect(section?.textContent).toContain('-0.34');
      expect(section?.querySelectorAll('[data-recorded-test-adjustment-row]')).toHaveLength(1);
      expect(section?.textContent).toContain(lang==='ar'?'لم يتم استلام أو صرف نقود فعلية':'no physical cash was received or paid');
    }
    expect(text).toContain(lang==='ar'?'ضريبة المرتجعات غير مؤكدة':'Refund VAT is not verified');
    m.shift.mockResolvedValue({data:shift(legacyMovement),error:null});m.day.mockResolvedValue({data:day(false),error:null});
    const oldShift=await fetchShiftClosingReportServer('synthetic-shift'),oldDay=await fetchDayClosingReportServer('synthetic-branch','2026-12-30');
    expect(oldShift.recordedTestSaleAdjustments).toBeUndefined();expect(oldDay.recordedTestSaleAdjustments).toBeUndefined();
    expect(oldShift.netSales).toBe(2.8);expect(oldDay.netSales).toBe(2.8);
    expect(buildThermalZReportText(oldShift,'EGP',lang)).not.toContain(label);
    for(const html of [buildThermalZReportHtml(oldShift,'EGP',lang),buildA4ZReportHtml(oldShift,'EGP',lang),buildA4DayClosingReportHtml(oldDay,'EGP',lang)])expect(doc(html).querySelector('[data-recorded-test-adjustment]')).toBeNull();
    expect(m.rpc.mock.calls.map(c=>c[0])).toEqual(['get_shift_closing_report','get_day_closing_report','get_shift_closing_report','get_day_closing_report']);
  });
  it('marks malformed/mismatched corrected net unavailable instead of passing legacy fallback off as the result',async()=>{
    const bad={...adjustedMovement,recorded_net_movement:1};
    m.shift.mockResolvedValue({data:shift(bad),error:null});
    m.day.mockResolvedValue({data:{...day(),cash_sales:1},error:null});
    const summary=await fetchShiftClosingReportServer('synthetic-shift');
    const report=await fetchDayClosingReportServer('synthetic-branch','2026-12-30');
    expect(summary.recordedCorrectedTotalsUnavailable).toBe(true);expect(report.recordedCorrectedTotalsUnavailable).toBe(true);
    expect(summary.returns).toBe(20);expect(report.returns).toBe(20);
    for(const output of [buildThermalZReportText(summary,'EGP','en'),buildThermalZReportHtml(summary,'EGP','en'),buildA4ZReportHtml(summary,'EGP','en'),buildA4DayClosingReportHtml(report,'EGP','en')])expect(output).toContain('Corrected net unavailable for verification');
    const invalidEvidence={...adjustedMovement,test_adjustments:[{...event,signed_cash:null}]};
    m.shift.mockResolvedValue({data:shift(invalidEvidence),error:null});
    const malformed=await fetchShiftClosingReportServer('synthetic-shift');
    expect(malformed.recordedTestSaleAdjustments).toEqual({status:'unavailable'});
    expect(buildThermalZReportText(malformed,'EGP','en')).toContain('Recorded correction details are unavailable');
    expect(doc(buildA4ZReportHtml(malformed,'EGP','en')).querySelector('[data-recorded-test-adjustment="unavailable"]')).not.toBeNull();
    const proof=evidence(day());expect(proof?.status).toBe('recorded');
    expect(verifyRecordedTestSaleDayTotals(day(),proof!)).toBe(true);
    expect(verifyRecordedTestSaleDayTotals({...day(),cash_sales:1},proof!)).toBe(false);
  });
});

it('day report distinguishes absent open-shift cash count and verified zero closed cash count',async()=>{
 m.day.mockResolvedValue({data:{...day(false),shifts:[
 {shift_id:'open-fixture',cashier_name:'Open fixture',opened_at:when,closed_at:null,opening_amount:10,expected_amount:null,actual_amount:null,difference:null,status:'open'},
 {shift_id:'closed-fixture',cashier_name:'Closed fixture',opened_at:when,closed_at:when,opening_amount:10,expected_amount:0,actual_amount:0,difference:0,status:'closed'}]},error:null});
 const report=await fetchDayClosingReportServer('synthetic-branch','2026-12-30');
 expect(report.shifts[0]).toMatchObject({expectedAmount:null,actualAmount:null,difference:null});
 expect(report.shifts[1]).toMatchObject({expectedAmount:0,actualAmount:0,difference:0});
 const output=doc(buildA4DayClosingReportHtml(report,'EGP','en'));
 const open=Array.from(output.querySelectorAll('tr')).find(row=>row.textContent?.includes('Open fixture'));
 expect(open?.textContent).toContain('Not counted');
 expect(open?.textContent).toContain('Unavailable');
 const closed=Array.from(output.querySelectorAll('tr')).find(row=>row.textContent?.includes('Closed fixture'));
 expect(closed?.textContent).not.toContain('Not counted');
});

it('day A4 shows the recorded payment methods and original tax basis without inventing net VAT or combining tender totals',async()=>{
 m.day.mockResolvedValue({data:{...day(false),payment_methods:[
 {method:'cash',invoice_count:1,sales_total:2.8,source_quality:'canonical'},
 {method:'credit',invoice_count:1,sales_total:5,source_quality:'receivable'},
 {method:'card',invoice_count:0,sales_total:null}]},error:null});
 const report=await fetchDayClosingReportServer('synthetic-branch','2026-12-30');
 const html=buildA4DayClosingReportHtml(report,'EGP','en'),section=doc(html).querySelector('[data-day-payment-methods]');
 expect(section?.textContent).toContain('Cash');expect(section?.textContent).toContain('2.80');
 expect(section?.textContent).toContain('Receivable');expect(section?.textContent).toContain('Unavailable');
 expect(html).toContain('Original sales tax');expect(html).toContain('Refund VAT is not verified');
 expect(report.netSales).toBe(2.8);
});
it('day raw-cost section labels the current gross issues source and does not call it net after returns',async()=>{
 m.day.mockResolvedValue({data:day(false),error:null});
 m.cost.mockResolvedValue({data:[{raw_material_id:'raw-fixture',raw_material_name:'Fixture raw',unit_name:'piece',consumed_quantity:4,actual_quantity:4,estimated_quantity:0,actual_cost:8,estimated_cost:0,displayed_cost:8}],error:null});
 const html=buildA4DayClosingReportHtml(await fetchDayClosingReportServer('synthetic-branch','2026-12-30'),'EGP','en');
 expect(html).toContain('Gross raw issues');expect(html).toContain('Returns are not deducted');expect(html).toContain('current cost view');
});
