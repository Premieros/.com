import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BranchSettings, Settings } from '@/lib/types';
import { mergeEffectiveSettings } from '@/context/SettingsContext';
import { buildReceiptHtml, printOpenReceiptLocally, type ReceiptData } from '@/features/pos/utils/printing';
import { safeThermalLogoSrc } from '@/features/pos/services/localPrintAgent';

const name = 'La Grill';
const branchLogo = 'data:image/png;base64,aGVsbG8=';
const global = { store_name: "JOHNA'S", logo_url: 'data:image/png;base64,d3Jvbmc=', receipt_width_mm: 80, currency: 'EGP' } as Settings;
const receipt = {
  invoice: 'POS-00029', branchName: name, items: [{ name: 'صنف عربي طويل', qty: 1, price: 12345678.9, total: 12345678.9 }],
  subtotal: 12345678.9, discount: 0, tax: 0, total: 12345678.9, paid: 0, change: 0,
  date: '2026-12-13T18:42:00Z', customerName: '', isOpenOrder: true,
} satisfies ReceiptData;
const settings = (w: number) => mergeEffectiveSettings({ ...global, receipt_width_mm: w }, { logo_url: branchLogo } as BranchSettings);
afterEach(() => {
  delete window.electronAPI;
  window.localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
describe('customer thermal receipts', () => {
  it.each([[58, 48], [80, 72]])('renders the issued receipt at %i mm with a %i mm safe content area', async (width, contentWidth) => {
    const html = await buildReceiptHtml(receipt, settings(width), 'ar', true, { authorize: false });
    expect(html).toContain(`max-width: ${contentWidth}mm`);
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('12,345,678.9 EGP');
    expect(html).toContain('الإجمالي');
    expect(html).toContain(branchLogo);
    expect(html).not.toContain('JOHNA');
    expect(html).not.toContain(global.logo_url);
  });
  it('never displays the global logo when the current branch has no uploaded logo', async () => {
    const html = await buildReceiptHtml(receipt, mergeEffectiveSettings(global, null), 'en', false, { authorize: false });
    expect(html).toContain(name);
    expect(html).not.toContain(global.logo_url);
    expect(html).not.toContain('<img class="brand-logo"');
    for (const src of ['https://example.com/img.png', 'javascript:alert(1)', 'data:image/svg+xml;base64,PHN2Zz4=', 'data:image/png;base64,'+'A'.repeat(100*1024)]) {
      expect(safeThermalLogoSrc(src)).toBe('');
    }
  });
  it('routes the open-check directly to the configured named cashier once and never retries an uncertain result', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const openSpy = vi.spyOn(window, 'open');
    const printSilent = vi.fn().mockRejectedValue(new Error('ipc unavailable after submit'));
    window.electronAPI = { isElectron: true, supportsReceiptHtml: true, printSilent } as unknown as NonNullable<Window['electronAPI']>;
    expect(await printOpenReceiptLocally(receipt, settings(58), 'ar', true)).toEqual({success:false,error:'CASHIER_PRINTER_NOT_CONFIGURED'});
    expect(printSilent).not.toHaveBeenCalled();
    window.localStorage.setItem('johns_pos_printer_routes', JSON.stringify({cashier:'Xprinter XP-80', kitchen:'Kitchen'}));
    expect(await printOpenReceiptLocally(receipt, settings(58), 'ar', true)).toEqual({success:false,error:'NATIVE_RECEIPT_PRINT_UNCONFIRMED'});
    expect(printSilent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      printerName: 'Xprinter XP-80', html: expect.stringContaining(branchLogo), paperWidthMm: 58, copies: 1,
    }));
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });
});
