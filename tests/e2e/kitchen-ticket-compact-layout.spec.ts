import { expect, test } from '@playwright/test';
import { buildFixedThermalTemplateHtml, type FixedThermalTemplate } from '../../src/features/pos/services/localPrintAgent';

for(const width of [58,80] as const) {
  test(`mobile WebKit scroll layout: compact kitchen ticket preserves content at ${width}mm`,async({page})=>{
    const long='صنفطويلجداً'.repeat(9);
    const modifier='إضافةطويلة'.repeat(7),note='بدونملحمنفضلك'.repeat(7);
    const template:FixedThermalTemplate={version:1,kind:'kitchen',isAr:true,paperWidthMm:width,
      storeName:'فرع الاختبار',storeSubtitle:'RESTAURANT',title:'تذكرة المطبخ',branchName:'فرع الاختبار',station:'محطة المطبخ',
      meta:[{label:'رقم الطلب',value:'POS-101'},{label:'الطاولة',value:'T-10'},{label:'نوع الطلب',value:'داخل الصالة'},{label:'وقت الطلب',value:'12:34'}],
      itemsHeading:'الأصناف',items:[{name:long,qty:'12.5',modifiers:[modifier],notes:note},{name:'صنف ثانٍ',qty:'2'}],
      footerLines:['نهاية الطلب']};
    const html=buildFixedThermalTemplateHtml(template);
    await page.setViewportSize({width:320,height:720});
    await page.setContent(html);
    await page.emulateMedia({media:'print'});
    // Match the relevant F2 route-width injection; no locally connected printer.
    await page.addStyleTag({content:`html,body{margin:0!important;width:${width}mm!important;max-width:${width}mm!important;min-width:0!important}.receipt{max-width:${width===58?48:72}mm!important;margin-inline:auto!important}`});
    const receipt=page.locator('.receipt');
    for(const value of [long,modifier,note,'12.5×','2×','محطة المطبخ','POS-101','T-10','داخل الصالة','صنف ثانٍ','نهاية الطلب'])await expect(receipt).toContainText(value);
    await expect(receipt.locator('.kitchen-item')).toHaveCount(2);
    const measure=()=>receipt.evaluate(el=>({height:el.getBoundingClientRect().height,width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth,
      rows:[...el.querySelectorAll('.brand,.station-name,.meta-row,.kitchen-main,.modifier,.note')].map(row=>({scroll:row.scrollWidth,client:row.clientWidth}))}));
    const compact=await measure();
    expect(compact.width).toBeLessThanOrEqual((width===58?48:72)*96/25.4+1);
    expect(compact.scroll).toBeLessThanOrEqual(compact.client+1);
    for(const row of compact.rows)expect(row.scroll).toBeLessThanOrEqual(row.client+1);
    // Restore prior decorative sizes on the identical real renderer output;
    // keep current safe wrapping and widths so the comparison is conservative.
    await page.addStyleTag({content:`
      .receipt{padding:${width===58?'3mm 2mm 3mm':'3.4mm 4mm 3.2mm'};font-size:11pt;line-height:1.26}
      .brand{font-size:26pt;margin:0 0 1.2mm}.brand-sub{font-size:8.5pt;letter-spacing:3.2px;margin-bottom:3mm}
      .title-row{padding:1.2mm 2mm;margin-bottom:1.5mm}.title{font-size:16.5pt}
      .station-card{margin:2.2mm 0 2.8mm;padding:1.6mm 2mm}.station-label{font-size:9pt;letter-spacing:1.8px}.station-name{font-size:17pt;margin-top:.6mm}
      .meta{margin:2.2mm 0 3mm;padding:1.4mm 2mm}.meta-row{gap:2mm;margin:.75mm 0;min-height:5.2mm}
      .section{margin-top:2mm;padding-top:2.5mm}.items-title{font-size:16.5pt;margin-bottom:2mm}.kitchen-item{padding:2mm 0}
      .kitchen-main{grid-template-columns:14mm minmax(0,1fr);gap:2mm;font-size:15pt}.qty-badge{padding:1mm .8mm;font-size:17pt}
      .modifier,.note{margin-top:1mm;margin-inline-start:16mm;font-size:11.3pt;line-height:1.25}.note{padding:1mm 1.2mm}
      .footer{margin-top:3mm}.footer-line{font-size:11.5pt;margin:1mm 0}.kitchen-end{font-size:13.5pt;margin-top:1.2mm}`});
    const old=await measure();
    expect(compact.height).toBeLessThan(old.height-10);
    // Customer output must not activate prep-only CSS.
    const customer=buildFixedThermalTemplateHtml({...template,kind:'customer'});
    expect(customer).not.toContain('Compact prep tickets');
  });
}
