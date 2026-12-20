import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePosOrder } from '@/features/pos/hooks/usePosOrder';
import type { Product } from '@/lib/types';

const mocks = vi.hoisted(() => ({
  t: (key: string) => key, process: vi.fn(), show: vi.fn(), next: vi.fn(), pinned: vi.fn(), audit: vi.fn(), token: vi.fn(),
}));
vi.mock('@/api',()=>({supabase:{}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'cashier'}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:mocks.t})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:mocks.show})}));
vi.mock('@/features/pos/hooks/usePosPermissions',()=>({usePosPermissions:()=>({canPrintKitchen:false})}));
vi.mock('@/features/pos/services/payment',()=>({
  processSaleForOrder:mocks.process,
  nextInvoiceNumber:mocks.next,
  createSaleOperationKey:mocks.token,
  fetchBranchWarehouseId:async()=>null,
}));
vi.mock('@/core/offline/warehouseBinding',()=>({getPinnedSaleWarehouse:mocks.pinned}));
vi.mock('@/core/repositories/warehouseSnapshotRefresh',()=>({refreshVerifiedWarehouseStock:vi.fn()}));
vi.mock('@/lib/audit',()=>({logAudit:mocks.audit}));

const product={id:'water',name:'Water',sale_price:20} as Product;
const setup=()=>{
  const hook=renderHook(()=>usePosOrder({
    branchId:'branch-a',branchName:'A',orderId:null,customers:[],
    effSettings:null,
    activeShift:{id:'shift-a',opened_at:'2026-01-01',expected:0,opening_amount:0},
    products:[product],stockMap:{water:5},
  }));
  act(()=>{ hook.result.current.setOrderType('takeaway'); hook.result.current.addToCart(product); });
  act(()=>hook.result.current.setPaidAmount(20));
  return hook;
};
beforeEach(()=>{
  vi.clearAllMocks();
  localStorage.clear();
  mocks.next.mockResolvedValue('INV-TEST');
  mocks.pinned.mockResolvedValue('fake-warehouse');
  mocks.token.mockReturnValue('sale:checkout-fixture-01');
  vi.stubGlobal('navigator',{onLine:true});
});
afterEach(()=>{vi.unstubAllGlobals(); localStorage.clear();});

it('keeps the cart and blocks a fresh offline outbox entry even after remounting an unresolved checkout',async()=>{
  mocks.process.mockResolvedValue({result:null,error:'Connection lost after sending'});
  const first=setup();
  await act(async()=>{expect(await first.result.current.completeSale()).toBe(false);});
  expect(mocks.process).toHaveBeenCalledOnce();
  expect(mocks.token).toHaveBeenCalledOnce();
  first.unmount();

  vi.stubGlobal('navigator',{onLine:false});
  const reopened=setup();
  await act(async()=>{expect(await reopened.result.current.completeSale()).toBe(false);});
  expect(reopened.result.current.cart).toHaveLength(1);
  expect(mocks.process).toHaveBeenCalledOnce();
  expect(mocks.pinned).not.toHaveBeenCalled();
  expect(mocks.show).toHaveBeenCalledWith(expect.stringContaining('no new sale was queued'),'warning');
});

it('shows a server-confirmed sale and clears the cart without waiting for audit logging',async()=>{
  mocks.process.mockResolvedValue({result:{success:true,sale_id:'confirmed-sale',invoice_number:'INV-TEST'},error:null});
  mocks.audit.mockImplementation(()=>new Promise(()=>{}));
  const hook=setup();
  await act(async()=>{expect(await hook.result.current.completeSale()).toBe(true);});
  expect(hook.result.current.cart).toHaveLength(0);
  expect(hook.result.current.lastReceipt?.invoice).toBe('INV-TEST');
  expect(mocks.audit).toHaveBeenCalledOnce();
});
