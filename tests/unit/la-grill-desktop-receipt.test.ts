import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Settings } from '@/lib/types';

const spy = vi.hoisted(() => ({
  print: vi.fn(),
  rpc: vi.fn(),
  query: vi.fn(),
  routes: vi.fn(),
  cloud: vi.fn(),
  popup: vi.fn(),
}));
vi.mock('@/api', () => ({supabase: {
  rpc: spy.rpc,
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: spy.query }) }) }),
}}));
vi.mock('@/lib/format', () => ({ escapeHtml: (text: string) => text }));
vi.mock('../../src/features/pos/services/cloudPrint', () => ({ enqueueCloudReceiptPrint: spy.cloud }));
vi.mock('../../src/features/pos/services/printMode', () => ({ isCloudPrintConfiguredForBranch: () => true }));
vi.mock('../../src/features/pos/services/browserPrint', () => ({ openBrowserPrintDocument: spy.popup }));
vi.mock('../../src/features/pos/services/localPrintAgent', () => ({
  getLocalPrinterRoutes: spy.routes,
  isSilentPrintEnabled: () => true,
  isRunningInElectron: () => true,
  buildFixedThermalTemplateHtml: () => '<html>fixture</html>',
  executeSilentPrint: vi.fn(),
}));
import { enqueueAutomaticReceiptPrint, printDesktopCashierReceipt } from '../../src/features/pos/utils/printing';

const receipt = { invoice: 'TEST-1', branchName: 'Demo', items: [], subtotal: 2, discount: 0, tax: 0,
  total: 2, paid: 2, change: 0, date: '2026-12-10', customerName: '' };
const args = { receipt, settings: { currency:'EGP', store_name:'La Grill' } as Settings, lang:'ar' as const, isAr:true, saleId:'sale-1' };

describe('desktop cashier receipts', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.stubGlobal('electronAPI', { isElectron:true, printSilent:spy.print });
    spy.routes.mockReturnValue({cashier:'TEST THERMAL'});
    spy.query.mockResolvedValue({data:{id:'sale-1',branch_id:'demo'}});
    spy.rpc.mockResolvedValue({data:{success:true}});
    spy.print.mockResolvedValue({success:true});
  });
  it('authorizes, submits once to the named printer and records success without a dialog or cloud fallback', async () => {
    await expect(enqueueAutomaticReceiptPrint(args)).resolves.toEqual({accepted:true});
    expect(spy.print).toHaveBeenCalledExactlyOnceWith({printerName:'TEST THERMAL',html:'<html>fixture</html>',paperWidthMm:80,copies:1});
    expect(spy.rpc.mock.calls.map(call => call[0])).toEqual(['authorize_sale_print','record_sale_print']);
    expect(spy.popup).not.toHaveBeenCalled();
    expect(spy.cloud).not.toHaveBeenCalled();
  });
  it('does not send or record if printer is missing or the returned sale differs', async () => {
    spy.routes.mockReturnValueOnce({});
    await expect(enqueueAutomaticReceiptPrint(args)).resolves.toMatchObject({error:'CASHIER_PRINTER_NOT_CONFIGURED'});
    await expect(enqueueAutomaticReceiptPrint({...args,saleId:'different-sale'})).resolves.toMatchObject({error:'RECEIPT_SALE_MISMATCH'});
    expect(spy.print).not.toHaveBeenCalled();
    expect(spy.rpc.mock.calls.map(call => call[0])).toEqual(['authorize_sale_print']);
  });
  it('does not fall back or record when printer acknowledgment is lost', async () => {
    spy.print.mockRejectedValue(new Error('IPC disconnected'));
    await expect(enqueueAutomaticReceiptPrint(args)).resolves.toMatchObject({error:'PRINT_OUTCOME_UNCONFIRMED'});
    expect(spy.print).toHaveBeenCalledTimes(1);
    expect(spy.rpc.mock.calls.map(call => call[0])).toEqual(['authorize_sale_print']);
    expect(spy.popup).not.toHaveBeenCalled();
    expect(spy.cloud).not.toHaveBeenCalled();
  });
  it('never submits a second print when recording after submission fails', async () => {
    spy.rpc.mockResolvedValueOnce({data:{success:true}}).mockRejectedValueOnce(new Error('record failed'));
    await expect(enqueueAutomaticReceiptPrint(args)).resolves.toMatchObject({error:'PRINT_SENT_RECORD_UNCONFIRMED'});
    expect(spy.print).toHaveBeenCalledTimes(1);
  });
  it('prints an open check without touching a settled sale', async () => {
    await expect(printDesktopCashierReceipt({...args,receipt:{...receipt,isOpenOrder:true}})).resolves.toEqual({accepted:true});
    expect(spy.rpc).not.toHaveBeenCalled();
    expect(spy.print).toHaveBeenCalledTimes(1);
  });
});
