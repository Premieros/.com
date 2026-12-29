// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  supabaseRpc: vi.fn(),
  dispatch: vi.fn(),
}));
vi.mock('@/api/rpc', () => ({ rpc: mocks.rpc }));
vi.mock('@/api', () => ({ supabase: { rpc: mocks.supabaseRpc } }));
vi.mock('@/lib/supabase', () => ({ supabase: {} }));
vi.mock('@/features/pos/services/kitchenDispatch', () => ({ dispatchKitchenStations: mocks.dispatch }));

import { sendOrderToKitchen } from '@/features/pos/services/kitchen';
import { claimCloudPrintJobs } from '@/features/pos/services/cloudPrint';
import { tryNativeKitchenPrint } from '@/features/pos/services/remoteKitchenPrinter';

const sent = [{ order_item_id: 'line1', product_name: 'قهوة', station_code: 'prep', quantity: 1 }];
const reply = { success: true, order_id: 'order', sent };
const template = {
  version: 1, kind: 'kitchen', isAr: true, paperWidthMm: 80, title: 'تذكرة المطبخ',
  storeName: 'Location', storeSubtitle: '', itemsHeading: 'الأصناف', meta: [],
  items: [{ qty: '1', name: 'قهوة' }], station: 'prep',
} as const;

describe('branch kitchen print from an authenticated staff phone', () => {
  beforeEach(() => { vi.resetAllMocks(); Reflect.deleteProperty(window,'electronAPI'); });

  it('reports queued and does not open a second transport for a confirmed branch queue', async () => {
    const stations = [{ station_code: 'prep', item_count: 1, state: 'queued' }];
    mocks.rpc.mockResolvedValueOnce({ error: null, data: { ...reply, branch_print_handled: true, branch_print_stations: stations } });
    const result = await sendOrderToKitchen({ p_order_id: 'order', p_branch_id: 'b1' });
    expect(result).toMatchObject({ success: true, dispatch: { status: 'complete', stations } });
    expect(mocks.dispatch).not.toHaveBeenCalled();
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.rpc).toHaveBeenCalledWith('send_to_kitchen_with_branch_print', expect.objectContaining({ p_order_id: 'order' }));
  });

  it('sends from regular Windows Chrome through the same branch queue as a phone', async () => {
    const ua=vi.spyOn(window.navigator,'userAgent','get').mockReturnValue('Mozilla/5.0 Windows NT 10.0 Chrome/131');
    try {
      const stations=[{station_code:'prep',item_count:1,state:'queued'}];
      mocks.rpc.mockResolvedValueOnce({error:null,data:{...reply,branch_print_handled:true,branch_print_stations:stations}});
      expect(await sendOrderToKitchen({p_order_id:'order',p_branch_id:'b1'})).toMatchObject({success:true,dispatch:{status:'complete',stations}});
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('send_to_kitchen_with_branch_print',expect.objectContaining({p_order_id:'order'}));
      expect(mocks.dispatch).not.toHaveBeenCalled();
    } finally {ua.mockRestore();}
  });
  it('honors disabled printing without local fallback', async () => {
    mocks.rpc.mockResolvedValueOnce({error:null,data:{...reply,branch_print_handled:true,branch_print_stations:[]}});
    expect(await sendOrderToKitchen({p_order_id:'order',p_branch_id:'b1'})).toMatchObject({success:true,dispatch:{status:'not_needed',stations:[]}});
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
  it('keeps the existing local dispatch only for branches that have not opted in', async () => {
    mocks.rpc.mockResolvedValueOnce({ error: null, data: reply });
    let finish!: (data: { error: null; data: typeof reply }) => void;
    mocks.rpc.mockReset().mockImplementationOnce(() => new Promise(resolve => { finish=resolve; }));
    const request = { p_order_id: 'order', p_branch_id: 'b2', branchName: 'La Grill' };
    const pending = sendOrderToKitchen(request);
    // A later branch selection must not rename or reroute the earlier confirmed send.
    request.p_branch_id='b1'; request.branchName='BUNKER';
    finish({error:null,data:reply});
    await pending;
    expect(mocks.dispatch).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ branchId: 'b2', items: sent, context:expect.objectContaining({branchName:'La Grill'}) }));
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('send_to_kitchen_with_branch_print', {p_order_id:'order',p_sent_by:null,p_is_ar:expect.any(Boolean)});
  });

  it('keeps the confirmed send when optional printing throws and never resubmits', async () => {
    mocks.rpc.mockResolvedValueOnce({ error: null, data: reply });
    mocks.dispatch.mockRejectedValueOnce(new Error('print response unavailable'));
    const result = await sendOrderToKitchen({ p_order_id: 'order', p_branch_id: 'b2' });
    expect(result).toMatchObject({ success: true, items_sent_count: 1, dispatch: { outcome_unconfirmed: true } });
    expect(mocks.rpc).toHaveBeenCalledOnce();
    expect(mocks.dispatch).toHaveBeenCalledOnce();
  });

  it('never submits a local print on refused or ambiguous send status', async () => {
    mocks.rpc.mockResolvedValueOnce({ error: { message: 'network error' }, data: null });
    const result = await sendOrderToKitchen({ p_order_id: 'order', p_branch_id: 'b1' });
    expect(result.success).toBe(false);
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });

  it('rejects a wrong-branch claim before a different branch printer can be invoked', async () => {
    mocks.supabaseRpc.mockResolvedValueOnce({ error: null, data: { success: true, jobs: [{ id: 'job', branch_id: 'b2' }] } });
    await expect(claimCloudPrintJobs('b1', 'agent')).rejects.toThrow('CLOUD_PRINT_BRANCH_SCOPE_MISMATCH');
    expect(mocks.supabaseRpc).toHaveBeenCalledExactlyOnceWith('claim_cloud_print_jobs', { p_branch_id: 'b1', p_agent_id: 'agent', p_limit: 12 });
  });

  it('uses precisely one named F2 printer and treats a timeout as terminal/unknown', async () => {
    const printSilent = vi.fn().mockResolvedValueOnce({ success: false, error: 'PRINT_UNCONFIRMED' });
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { isElectron: true, supportsReceiptHtml: true, printSilent } });
    const result = await tryNativeKitchenPrint({ printerName: 'Kitchen XP-80 (USB)', template: { ...template, items: [...template.items], meta: [] }, copies: 1, paperWidthMm: 80 });
    expect(printSilent).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ printerName: 'Kitchen XP-80 (USB)', html: expect.stringContaining('قهوة') }));
    expect(result).toEqual({ success: false, error: 'PRINT_OUTCOME_UNKNOWN' });
  });

  it('fails explicitly when the named printer is not installed without retrying itself', async () => {
    const printSilent = vi.fn().mockResolvedValueOnce({ success:false, error:'PRINTER_NOT_FOUND: Kitchen XP-80' });
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { isElectron: true, supportsReceiptHtml: true, printSilent } });
    const result = await tryNativeKitchenPrint({ printerName: 'Kitchen XP-80', template: { ...template, items: [...template.items], meta: [] }, copies: 1, paperWidthMm: 80 });
    expect(result).toEqual({ success:false, error:'PRINTER_NOT_FOUND: Kitchen XP-80' });
    expect(printSilent).toHaveBeenCalledOnce();
  });
});
