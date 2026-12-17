import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BranchSettings, Settings } from '@/lib/types';
import { mergeEffectiveSettings } from '@/context/SettingsContext';
import { buildReceiptFixedTemplate, buildReceiptThermalText, buildReceiptHtml, sendAuthorizedCustomerReceipt, printOpenReceiptLocally, type ReceiptData } from '@/features/pos/utils/printing';
import { buildFixedThermalTemplateHtml, safeThermalLogoSrc } from '@/features/pos/services/localPrintAgent';

const db = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn(), desktopRpc: vi.fn() }));
vi.mock('@/api', () => ({ supabase: db }));
vi.mock('@/api/rpc', () => ({ rpc: db.desktopRpc }));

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
  db.from.mockReset();
  db.rpc.mockReset();
  db.desktopRpc.mockReset();
});
describe('customer thermal receipts', () => {
  it('retains existing kitchen paper width, padding, metadata, and no customer image', () => {
    const html = buildFixedThermalTemplateHtml({version:1,kind:'kitchen',isAr:true,paperWidthMm:70,storeName:'Kitchen',storeSubtitle:'Prep',storeLogoSrc:branchLogo,title:'المطبخ',meta:[],itemsHeading:'الأصناف',items:[]});
    expect(html).toContain('size: 70mm auto');
    expect(html).toContain('width:70mm;min-width:70mm;max-width:70mm;');
    expect(html).toContain('padding: 3.4mm 4mm 3.2mm');
    expect(html).toContain('grid-template-columns: 1fr 23mm');
    expect(html).not.toContain(branchLogo);
  });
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
  it('puts the order reference in the box, retains the invoice number and uses only that branch’s details', () => {
    const a = mergeEffectiveSettings({ ...global, store_address: 'GLOBAL ADDRESS', store_phone: 'GLOBAL PHONE' }, {
      logo_url: branchLogo,
      receipt_commercial_registration: '000123',
      receipt_tax_registration: '<test>&42',
    } as BranchSettings);
    const data = {
      ...receipt, isOpenOrder: false, invoice: '#155', orderNumber: 'POS-055',
      orderTypeLabel: 'صالة', tableName: '14', customerName: 'عميل تجريبي',
      branchContact: { address: 'عنوان الفرع', phone: null },
    };
    const html = buildFixedThermalTemplateHtml(buildReceiptFixedTemplate(data, a, 'ar', true));
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelector('.receipt-reference bdi')?.textContent).toBe('POS-055');
    expect(doc.querySelector('.meta')?.textContent).toContain('#155');
    expect(doc.querySelector('.meta')?.textContent).toContain('عميل تجريبي');
    expect(doc.querySelector('.meta')?.textContent).toContain('صالة');
    expect(doc.querySelector('.meta')?.textContent).toContain('14');
    expect(doc.querySelectorAll('.registration-line bdi')[0]?.textContent).toBe('000123');
    expect(doc.querySelectorAll('.registration-line bdi')[1]?.textContent).toBe('<test>&42');
    expect(doc.querySelector('test')).toBeNull();
    expect(doc.querySelector('footer')?.textContent).toContain('عدد الأصناف: 1');
    expect(doc.querySelector('footer')?.textContent).toContain('عنوان الفرع');
    expect(html).not.toContain('GLOBAL');
    const plain = buildReceiptThermalText(data, a, 'ar', true);
    expect(plain).toContain('000123');
    expect(plain).toContain('عنوان الفرع');
    const other = mergeEffectiveSettings(a, { logo_url: null } as BranchSettings);
    const otherHtml = buildFixedThermalTemplateHtml(buildReceiptFixedTemplate(data, other, 'en', false));
    expect(otherHtml).not.toContain('000123');
    expect(otherHtml).not.toContain('Tax registration');
    expect(otherHtml).not.toContain(branchLogo);
  });
  it('marks an open check as unpaid and does not repeat its order reference or display payments', () => {
    const data = { ...receipt, orderNumber: receipt.invoice, payments: [{ method: 'cash', amount: 10 }] };
    const doc = new DOMParser().parseFromString(buildFixedThermalTemplateHtml(
      buildReceiptFixedTemplate(data, settings(58), 'en', false),
    ), 'text/html');
    expect(doc.querySelector('.receipt-reference bdi')?.textContent).toBe(receipt.invoice);
    expect(doc.querySelector('.meta')?.textContent).not.toContain(receipt.invoice);
    expect(doc.querySelector('.subtitle')?.textContent).toBe('NOT PAID');
    expect(doc.querySelector('.totals')?.textContent).not.toContain('Paid');
    expect(doc.querySelector('.totals')?.textContent).not.toContain('Cash');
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

describe('paid receipt authorization through native F2', () => {
  async function prepare(printSilent: ReturnType<typeof vi.fn>, withPrinter: boolean) {
    const query = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
      maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'sale-1', branch_id: 'branch-1' }, error: null }),
    };
    db.from.mockReturnValue(query);
    db.rpc.mockResolvedValue({ data: {success:true,print_number:1}, error:null });
    window.electronAPI = { isElectron: true, supportsReceiptHtml: true, printSilent } as unknown as NonNullable<Window['electronAPI']>;
    if (withPrinter) window.localStorage.setItem('johns_pos_printer_routes', JSON.stringify({cashier:'Xprinter XP-80'}));
    return buildReceiptHtml({
      ...receipt, saleId:'sale-1', isOpenOrder:false, invoice:'#101', paid:receipt.total,
    }, settings(80), 'ar', true);
  }
  it('authorizes the sale, sends the receipt once, records once only when IPC confirms, and rejects reused tokens', async () => {
    const printSilent = vi.fn().mockResolvedValue({success:true});
    const open = vi.spyOn(window, 'open');
    const html = await prepare(printSilent, true);
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('authorize_sale_print', expect.objectContaining({p_sale_id:'sale-1'}));
    expect(await sendAuthorizedCustomerReceipt(html, 80)).toEqual({success:true});
    expect(await sendAuthorizedCustomerReceipt(html, 80)).toEqual({success:false,error:'PRINT_AUTHORIZATION_EXPIRED'});
    await vi.waitFor(() => expect(db.rpc.mock.calls.map(([name])=>name)).toEqual(['authorize_sale_print','record_sale_print']));
    expect(printSilent).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });
  it('does not send or record a paid receipt without the named cashier mapping', async () => {
    const printSilent = vi.fn();
    const open = vi.spyOn(window, 'open');
    const html = await prepare(printSilent, false);
    expect(await sendAuthorizedCustomerReceipt(html, 80)).toEqual({success:false,error:'CASHIER_PRINTER_NOT_CONFIGURED'});
    expect(printSilent).not.toHaveBeenCalled();
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });
  it('does not repeat, record success or open a fallback dialog when native acknowledgement is uncertain', async () => {
    const printSilent = vi.fn().mockRejectedValue(new Error('timeout after submit'));
    const open = vi.spyOn(window, 'open');
    const html = await prepare(printSilent, true);
    expect(await sendAuthorizedCustomerReceipt(html, 80)).toEqual({success:false,error:'NATIVE_RECEIPT_PRINT_UNCONFIRMED'});
    expect(await sendAuthorizedCustomerReceipt(html, 80)).toEqual({success:false,error:'PRINT_AUTHORIZATION_EXPIRED'});
    expect(printSilent).toHaveBeenCalledTimes(1);
    expect(db.rpc).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });
  async function prepareOffline(status: object) {
    const send = vi.fn();
    const html = await prepare(send, false);
    Object.assign(window.electronAPI!, { supportsPrintQueue:true, getPrintQueueStatus:async()=>status });
    return {html,send};
  }
  function popup() {
    const win = {
      closed:false, close:vi.fn(), focus:vi.fn(), print:vi.fn(),
      document:{open:vi.fn(),write:vi.fn(),close:vi.fn(),title:''},
    };
    const open = vi.spyOn(window,'open').mockReturnValue(win as unknown as Window);
    return {win,open};
  }
  it('opens the authorized manual receipt only after the saved attempt starts', async () => {
    const {html,send} = await prepareOffline({active:false,branchId:null,deviceId:'device'});
    const {win} = popup();
    db.desktopRpc
      .mockImplementationOnce((_name,args)=>Promise.resolve({data:{success:true,ticketId:'manual-1',printerName:'XP-80',payload:{template:args.p_template}}}))
      .mockResolvedValueOnce({data:{success:true}});
    expect(await sendAuthorizedCustomerReceipt(html,80)).toEqual({success:true});
    expect(db.desktopRpc.mock.calls.map(([name])=>name)).toEqual(['desktop_print_reserve_manual_receipt','desktop_print_manual_started']);
    expect(win.document.write).toHaveBeenCalledWith(expect.stringContaining(branchLogo));
    expect(win.print).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
  it('does not launch Printing if the manual start result is lost', async () => {
    const {html,send} = await prepareOffline({active:false,branchId:null,deviceId:'device'});
    const {win} = popup();
    db.desktopRpc
      .mockImplementationOnce((_name,args)=>Promise.resolve({data:{success:true,ticketId:'manual-1',payload:{template:args.p_template}}}))
      .mockRejectedValueOnce(new Error('connection lost'));
    expect(await sendAuthorizedCustomerReceipt(html,80)).toEqual({success:false,error:'MANUAL_PRINT_START_UNCONFIRMED'});
    expect(win.print).not.toHaveBeenCalled();
    expect(win.close).toHaveBeenCalledOnce();
    expect(send).not.toHaveBeenCalled();
  });
  it.each([
    {active:false,branchId:null,deviceId:'device',lastError:'PRINT_API_CONTEXT_HTTP_403'},
    {active:true,branchId:'different-branch',deviceId:'device'},
  ])('does not change routes on authorization or branch refusal', async (status) => {
    const {html,send} = await prepareOffline(status);
    const {open} = popup();
    expect(await sendAuthorizedCustomerReceipt(html,80)).toMatchObject({success:false,error:'PRINT_CONTEXT_NOT_AUTHORIZED'});
    expect(open).not.toHaveBeenCalled();
    expect(db.desktopRpc).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

});
