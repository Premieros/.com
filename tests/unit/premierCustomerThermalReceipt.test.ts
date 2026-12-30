import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BranchSettings, Settings } from '@/lib/types';
import { mergeEffectiveSettings } from '@/context/SettingsContext';
import { buildReceiptHtml, buildReceiptFixedTemplate, enqueueAutomaticReceiptPrint, sendAuthorizedCustomerReceipt, printOpenReceiptLocally, type ReceiptData } from '@/features/pos/utils/printing';
import { saveCloudPrintAgentConfig } from '@/features/pos/services/cloudPrint';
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
  it.each([true, false])('keeps configured cloud auto-print and never opens a preview (accepted=%s)', async (accepted) => {
    saveCloudPrintAgentConfig({enabled:true,branchId:'branch-1'});
    const open = vi.spyOn(window,'open').mockReturnValue(null);
    db.rpc.mockResolvedValueOnce({data:accepted ? {success:true,job_id:'job-1'} : {success:false,error:'PRINT_UNCONFIRMED'},error:null});
    const result = await enqueueAutomaticReceiptPrint({saleId:'sale-1',branchId:'branch-1',receipt:{...receipt,isOpenOrder:false},settings:settings(80),lang:'ar',isAr:true});
    expect(result).toEqual(accepted ? {accepted:true,jobId:'job-1'} : {accepted:false,error:'PRINT_UNCONFIRMED'});
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('enqueue_cloud_receipt_print',expect.objectContaining({p_sale_id:'sale-1',p_idempotency_key:'receipt:auto:sale-1:1'}));
    expect(open).not.toHaveBeenCalled();
  });
  it.each([true,false])('keeps recorded paid receipt amounts and branch fields in the new presentation (Arabic=%s)', (ar) => {
    const lang=ar?'ar':'en';
    const issued:ReceiptData={...receipt,isOpenOrder:false,invoice:'#101',orderNumber:'ORDER-17',orderTypeLabel:'Takeaway',
      items:[{name:'Long item',qty:2,price:100,total:200},{name:'Other item',qty:1,price:50,total:50}],
      subtotal:250,discount:10,tax:12,deliveryFee:5,total:257,paid:260,change:3,
      payments:[{method:'cash',amount:100},{method:'card',amount:157}]};
    const branchSettings={...settings(58),store_phone:'01000000000',receipt_header:'Branch tagline',receipt_footer:'Config footer'};
    const template=buildReceiptFixedTemplate(issued,branchSettings,lang,ar);
    expect(template.meta[0].value).toBe('#101'); // Existing barcode/identity input.
    expect(template.meta.find(row=>row.label===(ar?'رقم الطلب':'Order'))?.value).toBe('ORDER-17');
    expect(template.presentation).toBe('issued_customer_receipt_v2');
    expect(template.meta.find(row=>row.label===(ar?'هاتف':'Tel'))?.value).toBe('01000000000');
    expect(template.totals?.map(r=>r.value)).toEqual(['250 EGP','-10 EGP','12 EGP','5 EGP','257 EGP','100 EGP','157 EGP','260 EGP','3 EGP']);
    expect(template.items.map(r=>[r.qty,r.price,r.total])).toEqual([['2','100 EGP','200 EGP'],['1','50 EGP','50 EGP']]);
    const html=buildFixedThermalTemplateHtml(template);
    const dom=new DOMParser().parseFromString(html,'text/html');
    expect(dom.querySelector('.identity-number')?.textContent).toBe('ORDER-17');
    expect(dom.querySelector('.meta')?.textContent).toContain('#101');
    expect(dom.querySelector('.receipt-contact')?.textContent).toContain('01000000000');
    expect(dom.querySelector('.receipt-count')?.textContent).toContain('2');
    expect(dom.querySelector('.footer')?.textContent).toContain('Config footer');
    expect(dom.querySelector('.slogan')?.textContent).toBe('Branch tagline');
    expect(dom.querySelector('.brand-logo')?.getAttribute('src')).toBe(branchLogo);
    expect(html).toBe(buildFixedThermalTemplateHtml(template)); // No dynamic print time or mutable snapshot.
    expect(new DOMParser().parseFromString(buildFixedThermalTemplateHtml({...template,presentation:undefined}),'text/html').querySelector('.receipt-identity')).toBeNull(); // Older queued snapshots.
    const open=buildReceiptFixedTemplate({...issued,isOpenOrder:true},branchSettings,lang,ar);
    const openDom=new DOMParser().parseFromString(buildFixedThermalTemplateHtml(open),'text/html');
    expect(open.presentation).toBeUndefined();
    expect(openDom.querySelector('.receipt-identity')).toBeNull();
    expect(openDom.querySelector('.receipt-count')).toBeNull();
    expect(open.footerLines?.join(' ')).toContain('01000000000');
    expect(open.totals?.some(r=>r.value==='157 EGP')).toBe(false);
    for (const custom of [ar?'إيصال العميل':'CUSTOMER RECEIPT',ar?'معاينة المرتجع':'REFUND PREVIEW']) {
      const document=buildReceiptFixedTemplate({...issued,documentTitle:custom,hidePaymentSummary:true},branchSettings,lang,ar);
      expect(document.presentation).toBeUndefined();
      expect(new DOMParser().parseFromString(buildFixedThermalTemplateHtml(document),'text/html').querySelector('.receipt-identity')).toBeNull();
      expect(document.footerLines?.join(' ')).toContain('01000000000');
    }
    expect(buildReceiptFixedTemplate(issued,{...branchSettings,customerReceiptLayout:'a4_invoice'},lang,ar).presentation).toBeUndefined();
  });
  it('uses the configured generic phone without claiming a branch-specific contact',()=>{
    const globalPhone={...global,store_phone:'01000000009'};
    const issued={...receipt,isOpenOrder:false};
    for(const branch of [null,{logo_url:branchLogo} as BranchSettings,{logo_url:'data:image/png;base64,dGVzdA=='} as BranchSettings]){
      const template=buildReceiptFixedTemplate(issued,mergeEffectiveSettings(globalPhone,branch),'en',false);
      const dom=new DOMParser().parseFromString(buildFixedThermalTemplateHtml(template),'text/html');
      expect(template.meta.find(row=>row.label==='Tel')?.value).toBe(globalPhone.store_phone);
      expect(dom.querySelector('.receipt-contact')?.textContent).toBe('Tel: 01000000009');
      expect(dom.body.textContent).not.toContain('Branch phone');
    }
  });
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
  it('leaves an eligible desktop manual fallback for an explicit receipt action, without opening or reserving it', async () => {
    const {html,send} = await prepareOffline({active:false,branchId:null,deviceId:'device'});
    const {open} = popup();
    const automatic = sendAuthorizedCustomerReceipt(html,80,{allowBrowserPreview:false});
    expect(await automatic).toEqual({success:false,error:'EXPLICIT_PRINT_REQUIRED'});
    expect(open).not.toHaveBeenCalled();
    expect(db.desktopRpc).not.toHaveBeenCalled();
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

describe('branch A4 sales invoice', () => {
  const a4Settings = () => mergeEffectiveSettings(global, {
    logo_url: branchLogo, customer_receipt_layout: 'a4_invoice',
  } as BranchSettings);
  const issued = {
    ...receipt, saleId: 'sale-1', isOpenOrder: false, invoice: '#101',
    customerName: 'عميل <script>alert(1)</script>', branchName:'فرع اختبار',
    items: Array.from({length: 32}, (_, i) => ({ name: 'صنف ' + i, qty: 2, price: 10, total: 20 })),
    subtotal:640, discount:10, tax:88.2, total:718.2, paid:718.2,
  } satisfies ReceiptData;

  it('renders complete escaped named customer invoice as A4, without restaurant metadata or global branding', async () => {
    const html = await buildReceiptHtml(issued, a4Settings(), 'ar', true, {authorize:false});
    expect(html).toContain('size:A4');
    expect(html).toContain('فاتورة بيع');
    expect(html).toContain('عميل &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('dir="rtl"');
    expect(html).toContain('718.20 EGP');
    expect(html).toContain('88.20 EGP');
    expect(html).toContain('thead{display:table-header-group}');
    expect(html).toContain('صنف 31');
    expect(html).toContain(branchLogo);
    expect(html).not.toContain(global.logo_url);
    expect(html).not.toContain('شكراً لزيارتكم');
    expect(html).not.toContain('johns-print-auth');
    expect(db.rpc).not.toHaveBeenCalled();
    const other = await buildReceiptHtml(issued, settings(80), 'ar', true, {authorize:false});
    expect(other).not.toContain('size:A4');
    expect(other).toContain('إيصال العميل');
    const en = await buildReceiptHtml(issued, a4Settings(), 'en', false, {authorize:false});
    expect(en).toContain('Sales invoice');
    expect(en).toContain('dir="ltr"');
  });

  it('never authorizes, queues, or opens A4 print automatically on payment', async () => {
    saveCloudPrintAgentConfig({enabled:true,branchId:'branch-1'});
    const open = vi.spyOn(window,'open').mockReturnValue(null);
    const printSilent = vi.fn();
    window.electronAPI = { isElectron:true, supportsReceiptHtml:true, printSilent } as unknown as NonNullable<Window['electronAPI']>;
    expect(await enqueueAutomaticReceiptPrint({saleId:'sale-1',branchId:'branch-1',receipt:issued,settings:a4Settings(),lang:'ar',isAr:true})).toEqual({accepted:false,error:'EXPLICIT_PRINT_REQUIRED'});
    expect(open).not.toHaveBeenCalled();
    expect(printSilent).not.toHaveBeenCalled();
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('honors authorization on explicit print, skips thermal queue and records the attempt once', async () => {
    db.from.mockReturnValue({
      select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),
      maybeSingle:vi.fn().mockResolvedValue({data:{id:'sale-1',branch_id:'branch-1'},error:null}),
    });
    db.rpc.mockResolvedValue({data:{success:true,print_number:1},error:null});
    saveCloudPrintAgentConfig({enabled:true,branchId:'branch-1'});
    const printSilent = vi.fn();
    window.electronAPI={isElectron:true,supportsReceiptHtml:true,printSilent} as unknown as NonNullable<Window['electronAPI']>;
    const win={closed:false,focus:vi.fn(),print:vi.fn(),document:{body:null,readyState:'complete',write:vi.fn(),close:vi.fn()}};
    const open=vi.spyOn(window,'open').mockReturnValue(win as unknown as Window);
    const html=await buildReceiptHtml(issued,a4Settings(),'ar',true);
    expect(await sendAuthorizedCustomerReceipt(html,80,{allowBrowserPreview:false})).toEqual({success:false,error:'EXPLICIT_PRINT_REQUIRED'});
    expect(open).not.toHaveBeenCalled();
    expect(await sendAuthorizedCustomerReceipt(html,80)).toEqual({success:true});
    await vi.waitFor(()=>expect(db.rpc.mock.calls.map(([name])=>name)).toEqual(['authorize_sale_print','record_sale_print']));
    expect(win.print).toHaveBeenCalledOnce();
    expect(win.document.write).toHaveBeenCalledWith(expect.stringContaining('size:A4'));
    expect(printSilent).not.toHaveBeenCalled();
    expect(await sendAuthorizedCustomerReceipt(html,80)).toEqual({success:false,error:'PRINT_AUTHORIZATION_EXPIRED'});
  });
});
