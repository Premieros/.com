import { expect, test } from '@playwright/test';
import { buildFixedThermalTemplateHtml, type FixedThermalTemplate } from '../../src/features/pos/services/localPrintAgent';

for(const paper of [58,80] as const) for(const ar of [true,false]) {
  test(`mobile WebKit scroll layout: paid receipt at ${paper}mm retains item values and order identity (Arabic=${ar})`,async({page})=>{
    const amount='12,345,678.90 EGP',longName=ar?'منتجطويلجداً'.repeat(9):'LongUnbrokenItemName'.repeat(6);
    const label=(arabic:string,english:string)=>ar?arabic:english;
    const template:FixedThermalTemplate={version:1,kind:'customer',presentation:'issued_customer_receipt_v2',isAr:ar,paperWidthMm:paper,storeName:label('فرع الاختبار','Fixture Branch'),storeSubtitle:'',
      title:label('إيصال العميل','CUSTOMER RECEIPT'),subtitle:label('نسخة العميل','CUSTOMER COPY'),slogan:'Branch tagline',
      meta:[{label:label('رقم الفاتورة','Invoice'),value:'#101'},{label:label('رقم الطلب','Order'),value:'ORDER-17'},
      {label:label('هاتف','Tel'),value:'01000000000'},{label:label('التاريخ','Date'),value:'2026-12-30 15:01'},{label:label('النوع','Type'),value:'Takeaway'}],
      itemsHeading:label('الأصناف','ITEMS'),items:[{qty:'12.5',name:longName,price:amount,total:amount},{qty:'1',name:'Second item',price:'10 EGP',total:'10 EGP'}],
      totals:[{label:label('المجموع الفرعي','Subtotal'),value:amount},{label:label('الخصم','Discount'),value:'-10 EGP'},
      {label:label('الضريبة','Tax'),value:'25 EGP'},{label:label('الإجمالي','TOTAL'),value:amount,emphasis:true},
      {label:label('نقدي','Cash'),value:'123 EGP'},{label:label('بطاقة','Card'),value:'456 EGP'},{label:label('المدفوع','Paid'),value:amount}],
      footerLines:['Configured footer']};
    await page.setViewportSize({width:320,height:720});
    await page.setContent(buildFixedThermalTemplateHtml(template));
    await page.emulateMedia({media:'print'});
    await page.addStyleTag({content:`html,body{margin:0!important;width:${paper}mm!important;max-width:${paper}mm!important;min-width:0!important}.receipt{max-width:${paper===58?48:72}mm!important;margin-inline:auto!important}`});
    const receipt=page.locator('.receipt');
    await expect(page.locator('html')).toHaveAttribute('dir',ar?'rtl':'ltr');
    await expect(receipt.locator('.identity-number')).toHaveText('ORDER-17');
    await expect(receipt.locator('.meta')).toContainText('#101');
    await expect(receipt.locator('.meta')).toContainText('2026-12-30 15:01');
    await expect(receipt.locator('.meta')).toContainText('Takeaway');
    await expect(receipt.locator('.receipt-contact')).toContainText('01000000000');
    await expect(receipt.locator('.items-head')).toBeVisible();
    await expect(receipt.locator('.customer-item')).toHaveCount(2);
    await expect(receipt.locator('.customer-item .item-name').first()).toHaveText(longName);
    await expect(receipt.locator('.customer-item .qty bdi').first()).toHaveText('12.5');
    await expect(receipt.locator('.customer-item .line-total bdi').first()).toHaveText(amount);
    await expect(receipt.locator('.customer-item .unit-price bdi').first()).toHaveText(amount);
    for(const value of ['-10 EGP','25 EGP','123 EGP','456 EGP'])await expect(receipt.locator('.totals')).toContainText(value);
    await expect(receipt.locator('.grand-total > span:last-child')).toHaveText(amount);
    await expect(receipt.locator('.receipt-count')).toContainText('2');
    await expect(receipt.locator('.footer')).toContainText('Configured footer');
    const bounds=await receipt.evaluate(el=>({width:el.getBoundingClientRect().width,scroll:el.scrollWidth,client:el.clientWidth,
      rows:[...el.querySelectorAll('.receipt-identity,.meta-row,.items-head,.customer-item,.unit-price,.line-total,.total-row')].map(row=>({scroll:row.scrollWidth,client:row.clientWidth}))}));
    expect(bounds.width).toBeLessThanOrEqual((paper===58?48:72)*96/25.4+1);
    expect(bounds.scroll).toBeLessThanOrEqual(bounds.client+1);
    for(const row of bounds.rows)expect(row.scroll).toBeLessThanOrEqual(row.client+1);
  });
}
