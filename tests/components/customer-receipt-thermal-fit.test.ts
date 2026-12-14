import { describe, expect, it } from 'vitest';
import { buildFixedThermalTemplateHtml } from '@/features/pos/services/localPrintAgent';

const amount = '12,345,678.90 EGP';
const longName = 'منتج طويل جداً للاختبار / Product with a very long name';
function renderReceipt(width: number, isAr: boolean) {
  return new DOMParser().parseFromString(buildFixedThermalTemplateHtml({
    version: 1, kind: 'customer', isAr, paperWidthMm: width,
    storeName: 'La Grill', storeSubtitle: '', title: isAr ? 'الحساب المفتوح' : 'OPEN CHECK',
    meta: [], itemsHeading: isAr ? 'الأصناف' : 'ITEMS',
    items: [{ qty: '3', name: longName, price: amount, total: amount }],
    totals: [{ label: isAr ? 'الإجمالي' : 'TOTAL', value: amount, emphasis: true }],
  }), 'text/html');
}

describe('customer receipt thermal fit', () => {
  it.each([[58, 48], [80, 72]])('renders %i mm stock with a %i mm safe printable content width', (paperWidth, printableWidth) => {
    const dom = renderReceipt(paperWidth, true);
    const style = document.createElement('style');
    style.textContent = dom.querySelector('style')!.textContent;
    document.head.appendChild(style);
    try {
      const rule = Array.from(style.sheet!.cssRules).find(
        (rule): rule is CSSStyleRule => 'selectorText' in rule && rule.selectorText === '.receipt',
      );
      expect(dom.querySelector('main.receipt')).not.toBeNull();
      expect(rule?.style.getPropertyValue('max-width')).toBe(`${printableWidth}mm`);
      expect(rule?.style.getPropertyValue('padding-left')).toBe('2mm');
      expect(rule?.style.getPropertyValue('padding-right')).toBe('2mm');
    } finally {
      style.remove();
    }
  });

  it.each([true, false])('renders long names separately from complete, direction-isolated amounts (Arabic=%s)', (isAr) => {
    const dom = renderReceipt(58, isAr);
    expect(dom.documentElement.dir).toBe(isAr ? 'rtl' : 'ltr');
    const item = dom.querySelector('.customer-item')!;
    expect(item.querySelector('.item-name')?.textContent).toBe(longName);
    for (const selector of ['.unit-price', '.line-total']) {
      const amountNode = item.querySelector(`${selector} bdi[dir="ltr"]`);
      expect(amountNode?.textContent).toBe(amount);
      expect(item.querySelector(`${selector} .item-field-label`)?.textContent).toBeTruthy();
    }
    expect(dom.querySelector('.grand-total > span:last-child')?.textContent).toBe(amount);
  });
});
