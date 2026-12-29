import { useMemo, useState } from 'react';
import { Select } from '@/components/Input';
import { useLanguage } from '@/context/LanguageContext';
import { mergeEffectiveSettings } from '@/context/SettingsContext';
import type { BranchSettings, Settings } from '@/lib/types';
import type { KitchenSendItem } from '../../types';
import { buildFixedThermalTemplateHtml, buildKitchenFixedTemplate } from '../../services/localPrintAgent';
import { buildA4InvoiceHtml, buildReceiptFixedTemplate } from '../../utils/printing';

export function buildThermalDesignSample(
  kind: 'kitchen' | 'customer',
  global: Settings,
  branchForm: Partial<BranchSettings>,
  branchName: string,
  isAr: boolean,
) {
  // The branch-bound draft is passed explicitly. The sample never authorizes,
  // enqueues, saves, or sends a print, and never includes operational receipts.
  const branch = { ...branchForm,
    receipt_header: branchForm.receipt_header || null,
    receipt_footer: branchForm.receipt_footer || null,
    logo_url: branchForm.logo_url || null,
  } as BranchSettings;
  const settings = mergeEffectiveSettings(global, branch);
  if (kind === 'customer') {
    return buildReceiptFixedTemplate({
      invoice: '#101', branchName, items: [{ name: isAr ? 'صنف تجريبي طويل الاسم' : 'Sample product with a long name', qty: 2, price: 50, total: 100 }],
      subtotal: 100, discount: 0, tax: 14, total: 114, paid: 114, change: 0,
      date: '2026-01-05T10:00:00Z', customerName: '', payments: [{ method: 'cash', amount: 114 }],
    }, settings, isAr ? 'ar' : 'en', isAr);
  }
  const item: KitchenSendItem = {
    send_id: 'preview', order_item_id: 'preview-item', product_id: null, product_name: isAr ? 'طبق تجريبي' : 'Sample dish',
    unit_name: null, quantity: 2, unit_price: 0, discount_amount: 0, bonus_quantity: 0, total: 0,
    notes: isAr ? 'بدون ملح' : 'No salt',
    modifiers: [{ option_name: 'جبنة إضافية', option_name_en: 'Extra cheese' } as NonNullable<KitchenSendItem['modifiers']>[number]],
  };
  return buildKitchenFixedTemplate(isAr ? 'المطبخ' : 'Kitchen', [item], {
    isAr, branchName, orderNumber: 'POS-101', tableName: isAr ? 'طاولة ١' : 'Table 1', orderType: 'dine_in', guestCount: 2,
    kitchenDesign: { width: settings.kitchenReceiptWidthOverride, heading: settings.kitchenReceiptHeading },
  });
}

export function ThermalPrintDesignPreview({ kind, settings, branchForm, branchName }: {
  kind: 'kitchen' | 'customer'; settings: Settings; branchForm: Partial<BranchSettings>; branchName: string;
}) {
  const { lang } = useLanguage();
  const [previewLanguage, setPreviewLanguage] = useState(lang === 'ar' ? 'ar' : 'en');
  const isAr = lang === 'ar';
  const sample = useMemo(
    () => buildThermalDesignSample(kind, settings, branchForm, branchName, previewLanguage === 'ar'),
    [kind, settings, branchForm, branchName, previewLanguage],
  );
  const a4 = kind === 'customer' && branchForm.customer_receipt_layout === 'a4_invoice';
  const html = useMemo(() => a4
    ? buildA4InvoiceHtml({
        invoice:'#101', branchName, customerName: previewLanguage === 'ar' ? 'عميل تجريبي' : 'Sample Customer',
        items:[{name:previewLanguage === 'ar' ? 'صنف تجريبي' : 'Sample item',qty:2,price:50,total:100}],
        subtotal:100,discount:0,tax:14,total:114,paid:114,change:0,date:'2026-01-05T10:00:00Z',
      }, mergeEffectiveSettings(settings, branchForm as BranchSettings), previewLanguage === 'ar')
    : buildFixedThermalTemplateHtml(sample), [a4, sample, branchName, previewLanguage, settings, branchForm]);
  const label = a4 ? (isAr ? 'معاينة فاتورة A4' : 'A4 invoice preview') : kind === 'customer' ? (isAr ? 'معاينة إيصال العميل' : 'Customer receipt preview') : (isAr ? 'معاينة تذكرة المطبخ' : 'Kitchen ticket preview');
  return (
    <div className="space-y-3 rounded-lg border border-ui-border bg-ui-page p-2">
      <Select label={isAr ? 'لغة المعاينة' : 'Preview language'} value={previewLanguage}
        onChange={(event) => setPreviewLanguage(event.target.value === 'ar' ? 'ar' : 'en')}>
        <option value="ar">العربية</option><option value="en">English</option>
      </Select>
      <iframe
        className="mx-auto block h-96 max-w-full rounded bg-white"
        style={{ width: a4 ? '100%' : `${sample.paperWidthMm}mm` }}
        title={label} sandbox="" srcDoc={html}
      />
    </div>
  );
}
