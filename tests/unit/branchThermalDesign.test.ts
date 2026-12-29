import { createElement } from 'react';
import { fireEvent, render, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { BranchSettings, Settings } from '@/lib/types';
import { mergeEffectiveSettings } from '@/context/SettingsContext';
import { applyKitchenPrintDesign, buildFixedThermalTemplateHtml } from '@/features/pos/services/localPrintAgent';
import { buildThermalDesignSample, ThermalPrintDesignPreview } from '@/features/pos/components/settings/ThermalPrintDesignPreview';

vi.mock('@/context/LanguageContext', () => ({useLanguage: () => ({lang:'ar'})}));

const global = { receipt_width_mm: 80, receipt_show_tax: true, currency: 'EGP', logo_url: 'wrong' } as Settings;
const a = {
  branch_id:'branch-a', customer_receipt_width_mm:58, customer_receipt_layout:'compact',
  kitchen_receipt_width_mm:80, kitchen_receipt_heading:'Prep • A',
} satisfies Partial<BranchSettings>;
const b = {
  branch_id:'branch-b', customer_receipt_width_mm:80, kitchen_receipt_width_mm:58, kitchen_receipt_heading:'Kitchen B',
} satisfies Partial<BranchSettings>;

describe('branch print design', () => {
  it('updates only the selected sandboxed sample language and replaces the preview when the branch changes', () => {
    const print = vi.spyOn(window,'print').mockImplementation(() => undefined);
    const pair = (branchForm: Partial<BranchSettings>, branchName: string) => createElement('div', null,
      createElement('section', {'aria-label':'customer'}, createElement(ThermalPrintDesignPreview, {kind:'customer', settings:global, branchForm, branchName})),
      createElement('section', {'aria-label':'kitchen'}, createElement(ThermalPrintDesignPreview, {kind:'kitchen', settings:global, branchForm, branchName})),
    );
    try {
      const { getByRole, rerender } = render(pair(a,'Branch A'));
      const customer = within(getByRole('region',{name:'customer'}));
      const kitchen = within(getByRole('region',{name:'kitchen'}));
      const customerFrame = () => customer.getByTitle('معاينة إيصال العميل') as HTMLIFrameElement;
      const kitchenFrame = () => kitchen.getByTitle('معاينة تذكرة المطبخ') as HTMLIFrameElement;
      expect(customerFrame().getAttribute('sandbox')).toBe('');
      expect(kitchenFrame().getAttribute('sandbox')).toBe('');
      fireEvent.change(customer.getByLabelText('لغة المعاينة'), {target:{value:'en'}});
      expect(customerFrame().srcdoc).toContain('dir="ltr"');
      expect(kitchenFrame().srcdoc).toContain('dir="rtl"');
      expect(kitchenFrame().srcdoc).toContain('Branch A');
      expect(kitchenFrame().srcdoc).not.toContain('JOHNA');
      rerender(pair(b,'Branch B'));
      expect(customerFrame().srcdoc).toContain('Branch B');
      expect(customerFrame().srcdoc).not.toContain('Branch A');
      expect(kitchenFrame().srcdoc).toContain('Kitchen B');
      expect(kitchenFrame().srcdoc).toContain('Branch B');
      expect(kitchenFrame().srcdoc).not.toContain('Branch A');
      expect(kitchenFrame().srcdoc).not.toContain('JOHNA');
      expect(kitchenFrame().srcdoc).not.toContain('Prep • A');
      expect(print).not.toHaveBeenCalled();
    } finally { print.mockRestore(); }
  });
  it('keeps independent customer/kitchen media and isolated per-branch settings through the real builders', () => {
    const aCustomer = buildThermalDesignSample('customer',global,a,'Branch A',true);
    const aKitchen = buildThermalDesignSample('kitchen',global,a,'Branch A',true);
    const bCustomer = buildThermalDesignSample('customer',global,b,'Branch B',false);
    const bKitchen = buildThermalDesignSample('kitchen',global,b,'Branch B',false);
    expect([aCustomer.paperWidthMm,aKitchen.paperWidthMm,bCustomer.paperWidthMm,bKitchen.paperWidthMm]).toEqual([58,80,80,58]);
    expect(aCustomer.customerLayout).toBe('compact');
    expect(bCustomer.customerLayout).toBe('standard');
    expect([aKitchen.title,bKitchen.title]).toEqual(['Prep • A','Kitchen B']);
    expect([aKitchen.storeName,bKitchen.storeName]).toEqual(['Branch A','Branch B']);
    const neutral = buildThermalDesignSample('kitchen',global,{},'  ',false);
    expect(neutral.storeName).toBe('Premier');
    const legacyBlank = buildFixedThermalTemplateHtml({...neutral,storeName:''});
    expect(legacyBlank).toContain('Premier');
    expect(legacyBlank).not.toContain('JOHNA');
    expect(aCustomer.totals?.map((row)=>row.value)).toContain('114 EGP');
    expect(aCustomer.totals?.map((row)=>row.value)).toContain('14 EGP');
    expect(aCustomer.meta[0].value).toBe('#101');
    expect(bKitchen.meta[0].value).toBe('POS-101');
    expect(buildFixedThermalTemplateHtml(aCustomer)).toContain('dir="rtl"');
    const prep = buildFixedThermalTemplateHtml(bKitchen);
    for (const required of ['Kitchen B','POS-101','Extra cheese','No salt','Table 1']) expect(prep).toContain(required);
    expect(prep).not.toContain('EGP');
  });

  it('reset inherits existing defaults without affecting unrelated branch settings', () => {
    const settings = mergeEffectiveSettings(global,{...a,customer_receipt_width_mm:null,customer_receipt_layout:null} as BranchSettings);
    expect(settings.receipt_width_mm).toBe(80);
    expect(settings.customerReceiptWidthOverride).toBeNull();
    expect(settings.kitchenReceiptWidthOverride).toBe(80);
    expect(settings.kitchenReceiptHeading).toBe('Prep • A');
    expect(buildThermalDesignSample('customer',global,{},'Unconfigured Branch',false).paperWidthMm).toBe(80);
  });

  it('only decorates permitted fields of an immutable kitchen ticket, escaping display heading', () => {
    const ticket = buildThermalDesignSample('kitchen',global,{},'Branch B',false);
    const next = applyKitchenPrintDesign(ticket,{width:58,heading:'<script>alert(1)</script>'});
    expect(next.items).toBe(ticket.items);
    expect(next.meta).toBe(ticket.meta);
    expect(next.station).toBe(ticket.station);
    const html = buildFixedThermalTemplateHtml(next);
    expect(html).toContain('&lt;script&gt;alert');
    expect(html).not.toContain('<script>');
    expect(ticket.title).toBe('KITCHEN TICKET');
    expect(next.paperWidthMm).toBe(58);
    const receipt = buildThermalDesignSample('customer',global,{},'Branch A',true);
    expect(applyKitchenPrintDesign(receipt,{width:58,heading:'other branch'})).toBe(receipt);
  });
});

it('previews A4 invoice only for the selected branch and leaves kitchen thermal', () => {
  const branchA = { ...a, customer_receipt_layout:'a4_invoice' } as const;
  const { getByTitle, rerender } = render(createElement(ThermalPrintDesignPreview,{
    kind:'customer', settings:global,branchForm:branchA,branchName:'Branch A',
  }));
  const frame=getByTitle('معاينة فاتورة A4') as HTMLIFrameElement;
  expect(frame.srcdoc).toContain('size:A4');
  expect(frame.srcdoc).toContain('عميل تجريبي');
  expect(frame.getAttribute('sandbox')).toBe('');
  rerender(createElement(ThermalPrintDesignPreview,{
    kind:'customer', settings:global,branchForm:b,branchName:'Branch B',
  }));
  const thermal=getByTitle('معاينة إيصال العميل') as HTMLIFrameElement;
  expect(thermal.srcdoc).not.toContain('size:A4');
  expect(thermal.srcdoc).toContain('Branch B');
  expect(buildThermalDesignSample('kitchen',global,branchA,'Branch A',true).paperWidthMm).toBe(80);
});
