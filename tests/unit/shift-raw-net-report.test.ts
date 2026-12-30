import {describe,expect,it,vi} from 'vitest';
vi.mock('@/api',()=>({supabase:{},shifts:{},costing:{}}));
import {mapShiftRawNetRows} from '@/features/trade/services/shiftClosingFinancials';
import {buildA4ZReportHtml,type ShiftClosingSummary} from '@/features/trade/services/shiftClosingReport';
const row={raw_material_id:'raw-1',raw_material_name:'CI tissue',unit_name:'pc',consumed_quantity:4,returned_quantity:4,net_quantity:0,recorded_issue_cost:16,recorded_return_cost:16,net_recorded_cost:0,zero_cost_issued_quantity:0,zero_cost_returned_quantity:0,cost_unknown:false};
const summary:ShiftClosingSummary={shiftId:'shift-1',branchId:'branch',branchName:'CI branch',cashierName:'CI user',openedAt:'2026-12-01T00:00:00Z',closedAt:null,openingAmount:0,expectedAmount:0,actualAmount:0,difference:0,notes:null,totalInvoices:0,grossSales:0,totalDiscounts:0,returns:0,voids:0,expenses:0,netRevenue:0,totalTaxes:0,netSales:0,avgTicket:0,orderTypes:[],paymentMethods:[],productsSold:[],ingredientsConsumed:[{materialId:'legacy',materialName:'LEGACY GROSS',quantity:4,unit:'pc',actualQuantity:4,estimatedQuantity:0,actualCost:16,estimatedCost:0,displayedCost:16}]};
describe('recorded net shift raw material reporting',()=>{
 it('shows 4 issued, 4 returned, net 0 rather than gross and historical estimated cost',()=>{
  const rows=mapShiftRawNetRows([row]);expect(rows[0]).toMatchObject({consumedQuantity:4,returnedQuantity:4,netQuantity:0,netRecordedCost:0});
  const html=buildA4ZReportHtml({...summary,recordedIngredientsConsumed:rows},'EGP','en');expect(html).toContain('Recorded net raw consumption for shift');expect(html).toContain('CI tissue');expect(html).toContain('Net');expect(html).toContain('Returned / voided');expect(html).not.toContain('LEGACY GROSS');expect(html).not.toContain('Negative Estimate');
  const material=html.slice(html.indexOf('CI tissue'),html.indexOf('CI tissue')+400);expect(material.match(/4 pc/g)).toHaveLength(2);expect(material).toContain('0 pc');
 });
 it('retains signed negative return-only net and explicit unknown/zero costs',()=>{
  const rows=mapShiftRawNetRows([{...row,consumed_quantity:0,returned_quantity:4,net_quantity:-4,recorded_issue_cost:0,recorded_return_cost:16,net_recorded_cost:-16},{...row,raw_material_id:'raw-2',consumed_quantity:1,returned_quantity:0,net_quantity:1,recorded_issue_cost:null,recorded_return_cost:0,net_recorded_cost:null,cost_unknown:true,zero_cost_issued_quantity:1}]);
  expect(rows[0]).toMatchObject({netQuantity:-4,netRecordedCost:-16});expect(rows[1]).toMatchObject({costUnknown:true,netRecordedCost:null,zeroCostIssuedQuantity:1});
  const html=buildA4ZReportHtml({...summary,recordedIngredientsConsumed:rows},'EGP','en');expect(html).toContain('-4 pc');expect(html).toContain('Unavailable');expect(html).toContain('Recorded zero-cost movements; no estimate');
 });
 it('does not turn missing results or inconsistent signed quantities into zero',()=>{
  expect(()=>mapShiftRawNetRows(null)).toThrow('SHIFT_REPORT_RAW_NET_UNAVAILABLE');expect(()=>mapShiftRawNetRows([{...row,net_quantity:null}])).toThrow('SHIFT_REPORT_RAW_NET_INVALID');expect(()=>mapShiftRawNetRows([{...row,net_quantity:4}])).toThrow('SHIFT_REPORT_RAW_NET_INVALID');
  const html=buildA4ZReportHtml({...summary,recordedIngredientsConsumed:[]},'EGP','en');expect(html).toContain('No recorded issue or return movements');expect(html).not.toContain('LEGACY GROSS');
 });
});
