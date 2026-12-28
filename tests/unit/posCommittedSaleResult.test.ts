import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessSalePayload } from '@/features/pos/services/payment';

const mocks = vi.hoisted(() => ({
  processSaleIdempotent: vi.fn(),
  processSaleSplitIdempotent: vi.fn(),
  processSaleManualPayment: vi.fn(),
  processSaleManualPaymentIdempotent: vi.fn(),
  recordLocalMovement: vi.fn(),
  getBranchSettings: vi.fn(),
  getGlobalSettings: vi.fn(),
  enqueueOfflineSaleIdempotent: vi.fn(),
  getSession: vi.fn(),
  branchPolicyRpc: vi.fn(),
  getActiveShift: vi.fn(),
}));

vi.mock('@/api', () => ({
  pos: {
    processSaleIdempotent: mocks.processSaleIdempotent,
    getActiveShift: mocks.getActiveShift,
    processSaleSplitIdempotent: mocks.processSaleSplitIdempotent,
    processSaleManualPayment: mocks.processSaleManualPayment,
    processSaleManualPaymentIdempotent: mocks.processSaleManualPaymentIdempotent,
  },
  supabase: { auth: { getSession: mocks.getSession }, rpc: mocks.branchPolicyRpc },
}));
vi.mock('@/core/repositories', () => ({
  SettingsRepository: {
    getBranchSettings: mocks.getBranchSettings,
    getGlobalSettings: mocks.getGlobalSettings,
  },
  InventoryRepository: {
    recordLocalMovement: mocks.recordLocalMovement,
  },
}));
vi.mock('@/core/offline/offlineStorage', () => ({ enqueueOfflineSaleIdempotent: mocks.enqueueOfflineSaleIdempotent }));
vi.mock('@/core/offline/warehouseBinding', () => ({ saveVerifiedSaleWarehouse: vi.fn() }));

import {
  armManualPaymentApproval,
  clearArmedManualPaymentApproval,
  processSaleForOrder,
} from '@/features/pos/services/payment';

const payload = {
  p_client_operation_key: 'operation-a',
  p_invoice_number: 'INV-123',
  p_branch_id: 'branch-1',
  p_shift_id: 'shift-1',
  p_warehouse_id: 'warehouse-1',
  p_customer_id: null,
  p_salesperson_id: null,
  p_subtotal: 100,
  p_discount_amount: 0,
  p_discount_type: 'amount',
  p_tax_amount: 0,
  p_bonus_amount: 0,
  p_total: 100,
  p_paid_amount: 100,
  p_payment_method: 'cash',
  p_status: 'completed',
  p_items: [{ product_id: 'product-1', quantity: 2 }],
  p_order_type: 'dine_in',
  p_table_id: null,
  p_order_id: 'order-1',
  p_guest_count: 1,
} as ProcessSalePayload;

describe('POS confirmed and queued sales survive local projection errors', () => {
  afterEach(() => vi.unstubAllGlobals());
  beforeEach(() => {
    vi.clearAllMocks();
    clearArmedManualPaymentApproval();
    mocks.getBranchSettings.mockResolvedValue({ allow_negative_stock: true });
    mocks.getGlobalSettings.mockResolvedValue({ allow_negative_stock: true });
    mocks.recordLocalMovement.mockRejectedValue(new Error('IndexedDB unavailable'));
    mocks.enqueueOfflineSaleIdempotent.mockImplementation(async (sale: { id: string }) => ({ id: sale.id, inserted: true }));
    mocks.getSession.mockResolvedValue({ data: { session: { user: { id: 'cashier-1' } } }, error: null });
    mocks.branchPolicyRpc.mockResolvedValue({ data: true, error: null });
    mocks.getActiveShift.mockResolvedValue({data:{open:false},error:null});
  });

  it('fails closed if the branch stock policy cannot be verified online', async () => {
    mocks.branchPolicyRpc.mockResolvedValueOnce({ data: null, error: { message: 'permission denied' } });
    const { result, error } = await processSaleForOrder(payload);
    expect(result).toBeNull();
    expect(error).toContain('STOCK_POLICY_UNAVAILABLE');
    expect(mocks.processSaleIdempotent).not.toHaveBeenCalled();
  });

  it('returns a real online RPC confirmation for a normal cash sale', async () => {
    mocks.processSaleIdempotent.mockResolvedValue({
      data: { success: true, sale_id: 'sale-1', invoice_number: 'INV-123' },
      error: null,
    });
    const { result, error } = await processSaleForOrder(payload);
    expect(error).toBeNull();
    expect(result?.success).toBe(true);
    expect(mocks.processSaleIdempotent).toHaveBeenCalledTimes(1);
    expect(mocks.recordLocalMovement).toHaveBeenCalledTimes(1);
  });

  it('preserves server success after a manager-approved manual transfer', async () => {
    armManualPaymentApproval({
      requestId: 'approved-1', method: 'bank_transfer',
      amount: 100, reference: 'REF-1',
    });
    mocks.processSaleManualPaymentIdempotent.mockResolvedValue({
      data: { success: true, sale_id: 'sale-2' }, error: null,
    });
    const { result, error } = await processSaleForOrder({
      ...payload,
      p_payment_method: 'bank_transfer',
    });
    expect(error).toBeNull();
    expect(result?.success).toBe(true);
    expect(mocks.processSaleManualPaymentIdempotent).toHaveBeenCalledTimes(1);
    expect(mocks.recordLocalMovement).toHaveBeenCalledTimes(1);
  });

  it('retries a manager-approved manual transfer with the same approval and operation key after a lost RPC response', async () => {
    armManualPaymentApproval({
      requestId: 'approved-retry', method: 'bank_transfer', amount: 100, reference: 'REF-RETRY',
    });
    mocks.processSaleManualPaymentIdempotent
      .mockResolvedValueOnce({ data: null, error: { message: 'network timeout' } })
      .mockResolvedValueOnce({ data: { success: true, sale_id: 'sale-retry', invoice_number: 'INV-123' }, error: null });

    const first = await processSaleForOrder({ ...payload, p_payment_method: 'bank_transfer' });
    const retry = await processSaleForOrder({ ...payload, p_payment_method: 'bank_transfer' });

    expect(first.result).toBeNull();
    expect(first.error).toContain('network timeout');
    expect(retry.error).toBeNull();
    expect(retry.result?.sale_id).toBe('sale-retry');
    expect(mocks.processSaleManualPaymentIdempotent).toHaveBeenCalledTimes(2);
    expect(mocks.processSaleManualPaymentIdempotent.mock.calls.map(([call]) => ({
      key: call.p_client_operation_key,
      approval: call.p_approval_request_id,
      reference: call.p_manual_reference,
    }))).toEqual([
      { key: 'operation-a', approval: 'approved-retry', reference: 'REF-RETRY' },
      { key: 'operation-a', approval: 'approved-retry', reference: 'REF-RETRY' },
    ]);
  });

  it('keeps an offline sale pending after its outbox commit even when stock cache fails', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const { result, error } = await processSaleForOrder(payload, 'offline');
    expect(error).toBeNull();
    expect(result?.success).toBe(true);
    expect(result?.offline).toBe(true);
    expect(result?.pending_sync).toBe(true);
    expect(mocks.enqueueOfflineSaleIdempotent).toHaveBeenCalledTimes(1);
    expect(mocks.recordLocalMovement).toHaveBeenCalledTimes(1);
    expect(mocks.processSaleIdempotent).not.toHaveBeenCalled();
  });

  it('keeps an offline capture when both stock cache and its warning fail', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {
      throw new Error('console unavailable');
    });
    try {
      const { result, error } = await processSaleForOrder(payload, 'offline');
      expect(error).toBeNull();
      expect(result?.pending_sync).toBe(true);
      expect(mocks.enqueueOfflineSaleIdempotent).toHaveBeenCalledTimes(1);
    } finally {
      warning.mockRestore();
    }
  });

  it('replay with the same operation key does not reproject queued stock', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    mocks.recordLocalMovement.mockResolvedValue(undefined);
    mocks.enqueueOfflineSaleIdempotent
      .mockResolvedValueOnce({ id: 'existing-capture', inserted: false });
    const { result, error } = await processSaleForOrder(payload, 'offline');
    expect(error).toBeNull();
    expect(result?.sale_id).toBe('existing-capture');
    expect(result?.pending_sync).toBe(true);
    expect(mocks.recordLocalMovement).not.toHaveBeenCalled();
  });

  it('fails closed when an operation key is reused with different financial data', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    mocks.enqueueOfflineSaleIdempotent.mockRejectedValueOnce(new Error('OFFLINE_SALE_OPERATION_KEY_CONFLICT'));
    const { result, error } = await processSaleForOrder(payload, 'offline');
    expect(result).toBeNull();
    expect(error).toBe('OFFLINE_SALE_OPERATION_KEY_CONFLICT');
    expect(mocks.recordLocalMovement).not.toHaveBeenCalled();
  });

  it('does not convert an online checkout to an offline sale when connectivity changes during a read', async () => {
    const network = { onLine: true };
    vi.stubGlobal('navigator', network);
    mocks.branchPolicyRpc.mockImplementationOnce(async () => {
      network.onLine = false;
      return { data: true, error: null };
    });
    const result = await processSaleForOrder(payload);
    expect(result).toMatchObject({ result: { success: false }, error: 'CHECK_CONNECTION_BEFORE_SETTLEMENT' });
    expect(mocks.enqueueOfflineSaleIdempotent).not.toHaveBeenCalled();
    expect(mocks.processSaleIdempotent).not.toHaveBeenCalled();
  });

  it('keeps the exact split allocation across slow preflight and explicit retry, never using the single-sale RPC', async () => {
    vi.stubGlobal('navigator', { onLine: true });
    const methods = [{ payment_method: 'cash', amount: 40 }, { payment_method: 'card', amount: 60 }] as const;
    const now = vi.spyOn(Date, 'now');
    const started = Date.now();
    mocks.branchPolicyRpc.mockImplementationOnce(async () => {
      now.mockReturnValue(started + 16000);
      return { data: true, error: null };
    });
    mocks.processSaleSplitIdempotent.mockResolvedValueOnce({ data: null, error: { message: 'lost response' } })
      .mockResolvedValueOnce({ data: { success: true, sale_id: 'same-sale', idempotent_replay: true }, error: null });
    try {
      expect((await processSaleForOrder(payload, 'online', methods)).error).toBe('lost response');
      expect((await processSaleForOrder(payload, 'online', methods)).result?.sale_id).toBe('same-sale');
      expect(mocks.processSaleSplitIdempotent).toHaveBeenCalledTimes(2);
      expect(mocks.processSaleSplitIdempotent.mock.calls.map(([args]) => [args.p_client_operation_key,args.p_payments]))
        .toEqual([[payload.p_client_operation_key,methods],[payload.p_client_operation_key,methods]]);
      expect(mocks.processSaleIdempotent).not.toHaveBeenCalled();
      expect(mocks.enqueueOfflineSaleIdempotent).not.toHaveBeenCalled();
    } finally { now.mockRestore(); }
  });

  it('never enqueues a requested split as an offline single tender', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const result = await processSaleForOrder(payload, 'offline', [
      { payment_method: 'cash', amount: 40 }, { payment_method: 'card', amount: 60 },
    ]);
    expect(result.error).toBe('SPLIT_PAYMENT_REQUIRES_ONLINE');
    expect(mocks.enqueueOfflineSaleIdempotent).not.toHaveBeenCalled();
  });

  it('does not generate a local confirmation when the server rejects the sale', async () => {
    mocks.processSaleIdempotent.mockResolvedValue({
      data: { success: false, error: 'ORDER_NOT_FULLY_SENT' },
      error: null,
    });
    const { result, error } = await processSaleForOrder(payload);
    expect(result?.success).toBe(false);
    expect(error).toContain('ORDER_NOT_FULLY_SENT');
    expect(mocks.recordLocalMovement).not.toHaveBeenCalled();
  });
});


describe('Explicit manufacturing direct sale shift policy', () => {
  const direct = {...payload,p_shift_id:null,p_order_id:null,p_order_type:'takeaway' as const};
  const factory = {business_type:'food_manufacturing',business_profile:{capabilities:['wholesale_sales','raw_materials']}};
  beforeEach(()=>{
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({data:{session:{user:{id:'cashier-1'}}},error:null});
    mocks.branchPolicyRpc.mockImplementation(async(name:string)=>({data:name==='get_branch_business_runtime'?factory:true,error:null}));
    mocks.getActiveShift.mockResolvedValue({data:{open:false},error:null});
    mocks.processSaleIdempotent.mockResolvedValue({data:{success:true,sale_id:'factory-sale'},error:null});
    mocks.processSaleSplitIdempotent.mockResolvedValue({data:{success:true,sale_id:'factory-split'},error:null});
  });
  it('uses online authorized explicit profile and submits an unchanged null shift for direct sale',async()=>{
    const r=await processSaleForOrder(direct,'online',undefined,true);
    expect(r.result?.success).toBe(true);
    expect(mocks.branchPolicyRpc).toHaveBeenCalledWith('get_branch_business_runtime',{p_branch_id:direct.p_branch_id});
    expect(mocks.getActiveShift).not.toHaveBeenCalled();
    expect(mocks.processSaleIdempotent).toHaveBeenCalledWith(expect.objectContaining({p_shift_id:null,p_order_id:null,p_branch_id:direct.p_branch_id}));
  });
  it('preserves the single stable split checkout and submits null shift only with verified factory',async()=>{
    const r=await processSaleForOrder(direct,'online',[{payment_method:'cash',amount:40},{payment_method:'card',amount:60}],true);
    expect(r.result?.success).toBe(true);
    expect(mocks.getActiveShift).not.toHaveBeenCalled();
    expect(mocks.processSaleSplitIdempotent).toHaveBeenCalledWith(expect.objectContaining({p_shift_id:null,p_order_id:null,p_branch_id:direct.p_branch_id}));
  });
  it.each([{business_type:'restaurant',business_profile:{capabilities:['wholesale_sales']}},{business_type:'food_manufacturing',business_profile:null},{business_type:'food_manufacturing',business_profile:{capabilities:['wholesale_sales','shifts']}}])('fails closed for nonmatching metadata %j',async(runtime)=>{
    mocks.branchPolicyRpc.mockImplementation(async(name:string)=>({data:name==='get_branch_business_runtime'?runtime:true,error:null}));
    expect((await processSaleForOrder(direct,'online',undefined,true)).error).toBe('SHIFT_REQUIRED');
    expect(mocks.processSaleIdempotent).not.toHaveBeenCalled();
  });
  it('does not loosen a linked order missing its open shift',async()=>{
    const r=await processSaleForOrder({...direct,p_order_id:'order-1'},'online',undefined,true);
    expect(r.error).toBe('SHIFT_REQUIRED');expect(mocks.getActiveShift).toHaveBeenCalledTimes(1);
    expect(mocks.processSaleIdempotent).not.toHaveBeenCalled();
    expect(mocks.branchPolicyRpc).not.toHaveBeenCalledWith('get_branch_business_runtime',expect.anything());
  });
});
