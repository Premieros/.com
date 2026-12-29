import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/lib/types';
import type { KitchenSendItem } from '@/features/pos/types';
import { dispatchKitchenStations } from '@/features/pos/services/kitchenDispatch';
import * as browserPrint from '@/features/pos/services/browserPrint';
import { enqueueAutomaticReceiptPrint, printOpenReceiptLocally, printPosKitchenTicket, sendAuthorizedCustomerReceipt, type ReceiptData } from '@/features/pos/utils/printing';

const settings = { receipt_width_mm: 80, kitchenReceiptWidthOverride:58, kitchenReceiptHeading:'Prep only',currency:'EGP' } as Settings;
const receipt: ReceiptData = {
  invoice:'OPEN-101', branchName:'La Grill', items:[], subtotal:0,discount:0,tax:0,total:0,paid:0,change:0,
  date:'2026-12-13T15:00:00Z',customerName:'',isOpenOrder:true,
};
const kitchenParams = {orderNumber:'OPEN-101',tableName:'Table 1',orderTypeLabel:'Dine in',guestCount:2,items:[],s:settings,isAr:false};
const makeItem = (name:string,station_code?:string): KitchenSendItem => ({
  send_id:name, order_item_id:name, product_id:null, product_name:name, unit_name:null, station_code,
  quantity:1, unit_price:0, discount_amount:0, bonus_quantity:0, total:0, notes:null,
});
function device(upgraded:boolean, routes:Record<string,string>) {
  const printSilent = vi.fn().mockResolvedValue({success:true});
  window.electronAPI = {isElectron:true,supportsReceiptHtml:upgraded,printSilent} as unknown as NonNullable<Window['electronAPI']>;
  window.localStorage.setItem('johns_pos_printer_routes',JSON.stringify(routes));
  const popup = vi.spyOn(window,'open').mockReturnValue(null);
  return {printSilent,popup};
}
afterEach(() => {
  delete window.electronAPI;
  window.localStorage.clear();
  vi.restoreAllMocks();
});

describe('automated POS actions in the browser', () => {
  it('never opens a kitchen preview after a send, but keeps the explicit print action', async () => {
    const popup = vi.spyOn(window, 'open').mockReturnValue(null);
    const automatic = printPosKitchenTicket(kitchenParams, [makeItem('Soup','kitchen')], { allowBrowserPreview: false });
    expect(await automatic).toEqual({success:false,error:'EXPLICIT_PRINT_REQUIRED'});
    expect(popup).not.toHaveBeenCalled();
    expect(await printPosKitchenTicket(kitchenParams)).toEqual({success:false,error:'KITCHEN_STATION_ASSIGNMENT_REQUIRED'});
    expect(popup).not.toHaveBeenCalled();
    await printPosKitchenTicket(kitchenParams, [makeItem('Soup','kitchen')]);
    expect(popup).toHaveBeenCalledOnce();
  });
  it('prints only the explicitly selected confirmed prep station, with branch and paper width', async () => {
    const popup=vi.spyOn(browserPrint,'openBrowserPrintDocument').mockReturnValue(true);
    const items=[{...makeItem('Soup','kitchen'),notes:'Confirmed soup note'}, {...makeItem('Coffee','bar'),notes:'Confirmed coffee note'}, {...makeItem('Retail water'),notes:'Retail note'},makeItem('Cashier item','cashier')];
    const params={...kitchenParams,branchName:'La Grill',orderNote:'Confirmed order note',items:[{name:'Unsent cake',qty:8,note:'Unsent cake note'}]};
    expect(await printPosKitchenTicket(params,items)).toEqual({success:false,error:'KITCHEN_STATION_SELECTION_REQUIRED'});
    expect(await printPosKitchenTicket(params,items,{stationCode:'missing'})).toEqual({success:false,error:'KITCHEN_STATION_ASSIGNMENT_REQUIRED'});
    expect(popup).not.toHaveBeenCalled();
    expect(await printPosKitchenTicket(params,items,{stationCode:'kitchen'})).toEqual({success:true});
    expect(popup).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Soup'),58);
    const html=popup.mock.calls[0][0];
    expect(html).toContain('La Grill');expect(html).toContain('kitchen');expect(html).toContain('Prep only');
    expect(html).not.toContain('Coffee');expect(html).not.toContain('Retail water');expect(html).not.toContain('Cashier item');
    expect(html).toContain('Confirmed order note');expect(html).toContain('Confirmed soup note');
    expect(html).not.toContain('Confirmed coffee note');expect(html).not.toContain('Retail note');
    expect(html).not.toContain('Unsent cake');expect(html).not.toContain('Unsent cake note');expect(html).not.toContain("JOHNA'S");
    popup.mockClear();
    expect(await printPosKitchenTicket(params,items,{stationCode:'bar'})).toEqual({success:true});
    expect(popup).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Coffee'),58);
    expect(popup.mock.calls[0][0]).toContain('Confirmed coffee note');
    expect(popup.mock.calls[0][0]).not.toContain('Confirmed soup note');
    expect(popup.mock.calls[0][0]).not.toContain('Soup');
  });
  it('does not treat plain Windows Chrome as a native printer for automatic receipts', async () => {
    const ua=vi.spyOn(window.navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 Windows NT 10.0 Chrome/131');
    const popup=vi.spyOn(window,'open').mockReturnValue(null);
    try {
      expect(await enqueueAutomaticReceiptPrint({saleId:'sale-win',branchId:'branch-1',receipt:{...receipt,isOpenOrder:false,saleId:'sale-win'},settings,lang:'en',isAr:false})).toEqual({accepted:false,error:'EXPLICIT_PRINT_REQUIRED'});
      expect(popup).not.toHaveBeenCalled();
    } finally {ua.mockRestore();}
  });
  it('does not reserve or open a browser receipt when automatic payment has no silent route', async () => {
    const popup = vi.spyOn(window, 'open').mockReturnValue(null);
    expect(await enqueueAutomaticReceiptPrint({
      saleId:'sale-1', branchId:'branch-1', receipt:{...receipt,isOpenOrder:false,saleId:'sale-1'}, settings, lang:'en', isAr:false,
    })).toEqual({accepted:false,error:'EXPLICIT_PRINT_REQUIRED'});
    expect(popup).not.toHaveBeenCalled();
  });
});

describe('POS Windows print contracts', () => {
  it('returns an upgrade error without ever opening a popup in older Electron', async () => {
    const {printSilent,popup}=device(false,{cashier:'XP-80',kitchen:'Kitchen'});
    expect(await printOpenReceiptLocally(receipt,settings,'en',false)).toEqual({success:false,error:'NATIVE_PRINT_UPGRADE_REQUIRED'});
    expect(await sendAuthorizedCustomerReceipt('<html></html>',80)).toEqual({success:false,error:'NATIVE_PRINT_UPGRADE_REQUIRED'});
    expect(await printPosKitchenTicket(kitchenParams,[makeItem('Soup','kitchen')])).toEqual({success:false,error:'NATIVE_PRINT_UPGRADE_REQUIRED'});
    const sent=await dispatchKitchenStations({orderId:'order',branchId:'branch',context:{isAr:false},items:[makeItem('Soup','kitchen')]});
    expect(sent.stations[0]).toMatchObject({state:'failed',detail:'NATIVE_PRINT_UPGRADE_REQUIRED'});
    expect(printSilent).not.toHaveBeenCalled();
    expect(popup).not.toHaveBeenCalled();
  });
  it('never sends a customer receipt to the main kitchen mapping', async () => {
    const {printSilent,popup}=device(true,{main:'Kitchen'});
    expect(await printOpenReceiptLocally(receipt,settings,'en',false)).toEqual({success:false,error:'CASHIER_PRINTER_NOT_CONFIGURED'});
    expect(printSilent).not.toHaveBeenCalled();
    expect(popup).not.toHaveBeenCalled();
  });
  it('does not guess from the cart or submit any job if a confirmed station lacks its exact mapping', async () => {
    const {printSilent,popup}=device(true,{main:'Default',kitchen:'Kitchen'});
    expect(await printPosKitchenTicket(kitchenParams)).toEqual({success:false,error:'KITCHEN_STATION_ASSIGNMENT_REQUIRED'});
    expect(await printPosKitchenTicket(kitchenParams,[makeItem('Soup','kitchen'),makeItem('Coffee','bar')])).toEqual({success:false,error:'PRINTER_ROUTE_MISSING:bar'});
    expect(printSilent).not.toHaveBeenCalled();
    expect(popup).not.toHaveBeenCalled();
  });
  it('uses one exactly named configured station and never prints non-prep or cashier items', async () => {
    const {printSilent,popup}=device(true,{main:'Default',kitchen:'Named kitchen'});
    expect(await printPosKitchenTicket({...kitchenParams,branchName:'BUNKER'},[makeItem('Soup','kitchen'),makeItem('Retail water'),makeItem('Cashier line','cashier')])).toEqual({success:true});
    expect(printSilent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({printerName:'Named kitchen',paperWidthMm:58,html:expect.stringContaining('Prep only')}));
    const html=printSilent.mock.calls[0][0].html;
    expect(html).toContain('Soup');
    expect(html).toContain('BUNKER');
    expect(html).not.toContain('La Grill');
    expect(html).not.toContain('JOHNA');
    expect(html).not.toContain('Retail water');
    expect(html).not.toContain('Cashier line');
    expect(popup).not.toHaveBeenCalled();
  });
  it('sends normal non-cloud kitchen jobs directly in current Electron with no dialog fallback', async () => {
    const {printSilent,popup}=device(true,{kitchen:'Named kitchen'});
    printSilent.mockRejectedValueOnce(new Error('unknown after submit'));
    const sent=await dispatchKitchenStations({orderId:'order',branchId:'branch',context:{isAr:false},items:[makeItem('Soup','kitchen')]});
    expect(sent.stations[0]).toMatchObject({state:'failed'});
    expect(printSilent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({printerName:'Named kitchen'}));
    expect(popup).not.toHaveBeenCalled();
  });
});
