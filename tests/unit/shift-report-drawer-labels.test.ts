// @vitest-environment jsdom
import {describe,expect,it,vi} from 'vitest';
vi.mock('@/api',()=>({supabase:{}}));
import {buildThermalZReportText,buildThermalZReportHtml,buildA4ZReportHtml,type ShiftClosingSummary} from '@/features/trade/services/shiftClosingReport';
const fixture:ShiftClosingSummary={shiftId:'synthetic-shift',branchId:'synthetic-branch',branchName:'CI branch',cashierName:'CI cashier',
  openedAt:'2026-12-30T07:00:00Z',closedAt:'2026-12-30T10:00:00Z',openingAmount:100,expectedAmount:350,actualAmount:340,difference:-10,notes:null,
  totalInvoices:2,grossSales:500,totalDiscounts:0,returns:0,voids:0,expenses:30,netRevenue:470,totalTaxes:0,netSales:500,avgTicket:250,
  orderTypes:[],paymentMethods:[{method:'cash',label:'Cash',count:1,total:300},{method:'card',label:'Card',count:1,total:200}],
  productsSold:[],ingredientsConsumed:[]};
const labels={
 en:{expected:'Expected cash to count',movement:'Net drawer movement (excludes opening)',actual:'Actual recorded cash count',difference:'Recorded difference (short / over)',net:'Net Sales (all payment methods)',notCounted:'Not counted yet',entered:'Entered count (before-close preview)',previewDifference:'Preview difference'},
 ar:{expected:'المبلغ المطلوب عدّه بالدرج (المتوقع)',movement:'صافي حركة الدرج (دون رصيد الافتتاح)',actual:'النقدية الفعلية المسجلة (العد)',difference:'الفارق المسجل (عجز / زيادة)',net:'صافي المبيعات (كل طرق الدفع)',notCounted:'لم يتم العد بعد',entered:'النقدية المدخلة (معاينة قبل الإغلاق)',previewDifference:'الفارق في المعاينة'},
};
function rowValue(html:string,label:string){
  const doc=new DOMParser().parseFromString(html,'text/html');
  const field=Array.from(doc.querySelectorAll('td,span')).find(el=>el.textContent?.trim()===label+':');
  return field?.parentElement?.textContent?.replace(/\s+/g,' ').trim()||'';
}
for(const lang of ['en','ar'] as const){
  describe('drawer closing labels '+lang,()=>{
    const l=labels[lang];
    it('distinguishes count target, net cash movement, actual count, recorded difference and all tender sales in three formats',()=>{
      const raw=buildThermalZReportText(fixture,'EGP',lang);
      for(const [label,n] of [[l.expected,350],[l.movement,250],[l.actual,340],[l.difference,-10],[l.net,500]] as const){
        expect(raw.split('\r\n').find(r=>r.startsWith(label+':'))).toContain(String(n)+' EGP');
      }
      for(const html of [buildThermalZReportHtml(fixture,'EGP',lang),buildA4ZReportHtml(fixture,'EGP',lang)]){
        for(const [label,n] of [[l.expected,350],[l.movement,250],[l.actual,340],[l.difference,-10],[l.net,500]] as const)
          expect(rowValue(html,label)).toContain(String(n));
      }
      expect(buildA4ZReportHtml(fixture,'EGP',lang)).not.toContain('Net Revenue:');
      expect(fixture.expectedAmount).toBe(350);expect(fixture.difference).toBe(-10);
    });
    it('explicitly distinguishes uncounted open shifts, entered open preview, closed zero and negative net cash',()=>{
      const open={...fixture,closedAt:null,actualAmount:0,difference:0};
      for(const render of [buildThermalZReportText,buildThermalZReportHtml,buildA4ZReportHtml]){
        expect(render(open,'EGP',lang)).toContain(l.notCounted);
        const preview=render({...open,actualPreviewEntered:true,actualAmount:42,difference:-308},'EGP',lang);
        expect(preview).toContain(l.entered);expect(preview).toContain(l.previewDifference);expect(preview).not.toContain(l.notCounted);
        const closed=render({...fixture,actualAmount:0,expectedAmount:0,difference:0},'EGP',lang);
        expect(closed).not.toContain(l.notCounted);
        expect(closed).toContain(l.actual);expect(closed).toContain('-100');
      }
      for(const html of [buildThermalZReportHtml({...fixture,actualAmount:0,expectedAmount:0,difference:0},'EGP',lang),buildA4ZReportHtml({...fixture,actualAmount:0,expectedAmount:0,difference:0},'EGP',lang)]){
        expect(rowValue(html,l.actual)).toContain('0.00');expect(rowValue(html,l.expected)).toContain('0.00');
      }
    });
  });
}
