import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { usePosOrder } from '@/features/pos/hooks/usePosOrder';
import type { Product } from '@/lib/types';

const mocks=vi.hoisted(()=>({
 t:(key:string)=>key, process:vi.fn(), preview:vi.fn(), show:vi.fn(), next:vi.fn(), audit:vi.fn(), token:vi.fn(),
 owner:'11111111-1111-4111-8111-111111111111',branch:'22222222-2222-4222-8222-222222222222',
 warehouse:'33333333-3333-4333-8333-333333333333',raw:'44444444-4444-4444-8444-444444444444',unit:'55555555-5555-4555-8555-555555555555',
}));
vi.mock('@/api',()=>({supabase:{},pos:{previewStrictDirectRawShortage:mocks.preview}}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:mocks.owner}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:mocks.t})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:mocks.show})}));
vi.mock('@/features/pos/hooks/usePosPermissions',()=>({usePosPermissions:()=>({canPrintKitchen:false})}));
vi.mock('@/features/pos/services/payment',()=>({
 processSaleForOrder:mocks.process,nextInvoiceNumber:mocks.next,createSaleOperationKey:mocks.token,
 fetchBranchWarehouseId:async()=>mocks.warehouse,
}));
vi.mock('@/core/offline/warehouseBinding',()=>({getPinnedSaleWarehouse:vi.fn()}));
vi.mock('@/core/repositories/warehouseSnapshotRefresh',()=>({refreshVerifiedWarehouseStock:vi.fn()}));
vi.mock('@/lib/audit',()=>({logAudit:mocks.audit}));
const product={id:'water',name:'Water',sale_price:20} as Product;
const operation='sale:raw-shortage-fixture';
const plan=()=>({complete:true,provenance:'premier_explicit_raw_cart_v1',branch_id:mocks.branch,warehouse_id:mocks.warehouse,
 observed_at:'2026-12-30T12:30:00Z',shortages:[{raw_material_id:mocks.raw,unit_id:mocks.unit,required:5,available:3,shortage:2}]});
const setup=(stock=5,add=true)=>{
 const hook=renderHook(({stock})=>usePosOrder({branchId:mocks.branch,branchName:'A',orderId:null,customers:[],effSettings:null,
  activeShift:{id:'shift-a',opened_at:'2026-01-01',expected:0,opening_amount:0},products:[product],stockMap:{water:stock}}),{initialProps:{stock}});
 if(add){act(()=>hook.result.current.addToCart(product));act(()=>hook.result.current.setPaidAmount(20));}
 return hook;
};
beforeEach(()=>{
 vi.clearAllMocks();localStorage.clear();mocks.next.mockResolvedValue('INV-TEST');mocks.token.mockReturnValue(operation);
 mocks.preview.mockResolvedValue({data:{success:true,preview_only:true,raw_shortage:plan()},error:null});
 vi.stubGlobal('navigator',{onLine:true});
});
afterEach(()=>{vi.unstubAllGlobals();localStorage.clear();});
it('confirmed raw refusal exposes exact advice and keeps cart, without preflight or unresolved marker',async()=>{
 mocks.process.mockResolvedValue({result:{success:false,error:'INSUFFICIENT_RAW_MATERIAL_STOCK',checkout_refused:true,client_operation_key:operation,idempotent_replay:false,raw_shortage:plan()},error:'INSUFFICIENT_RAW_MATERIAL_STOCK'});
 const hook=setup();
 await act(async()=>{expect(await hook.result.current.completeSale()).toBe(false);});
 expect(hook.result.current.rawShortageAdvice).toMatchObject({source:'checkout_refusal',lines:[{rawMaterialId:mocks.raw,quantity:2}]});
 expect(hook.result.current.cart).toHaveLength(1);
 expect(hook.result.current.hasUnresolvedCheckout()).toBe(false);
 expect(mocks.preview).not.toHaveBeenCalled();
});
it('strict local checkout block requests read-only raw guidance without sending sale or clearing cart',async()=>{
 const hook=setup();
 hook.rerender({stock:0});
 await act(async()=>{expect(await hook.result.current.completeSale()).toBe(false);});
 expect(mocks.process).not.toHaveBeenCalled();
 expect(mocks.next).not.toHaveBeenCalled();
 expect(mocks.preview).toHaveBeenCalledWith(expect.objectContaining({p_branch_id:mocks.branch,p_warehouse_id:mocks.warehouse,p_items:[expect.objectContaining({product_id:product.id,quantity:1})]}));
 expect(hook.result.current.rawShortageAdvice).toMatchObject({source:'before_send'});
 expect(hook.result.current.cart).toHaveLength(1);
});
it('blocked item addition previews attempted quantities but does not put an unavailable item into the cart',async()=>{
 const hook=setup(0,false);
 act(()=>hook.result.current.addToCart(product,2));
 await waitFor(()=>expect(hook.result.current.rawShortageAdvice).toMatchObject({source:'before_send'}));
 expect(hook.result.current.cart).toHaveLength(0);
 expect(mocks.preview).toHaveBeenCalledWith(expect.objectContaining({p_items:[expect.objectContaining({product_id:product.id,quantity:2})]}));
 expect(mocks.process).not.toHaveBeenCalled();
});
it('explicit before-send service block clears only a new local marker and requests advice',async()=>{
 mocks.process.mockResolvedValue({result:null,error:'INSUFFICIENT_STOCK',localStockBlock:true});
 const hook=setup();
 await act(async()=>{expect(await hook.result.current.completeSale()).toBe(false);});
 expect(hook.result.current.hasUnresolvedCheckout()).toBe(false);
 expect(hook.result.current.rawShortageAdvice).toMatchObject({source:'before_send'});
 expect(mocks.preview).toHaveBeenCalledOnce();
});
it('does not open advice or discard a prior uncertain financial attempt',async()=>{
 mocks.process.mockResolvedValueOnce({result:null,error:'Connection lost after sending'})
  .mockResolvedValueOnce({result:null,error:'INSUFFICIENT_STOCK',localStockBlock:true});
 const hook=setup();
 await act(async()=>{expect(await hook.result.current.completeSale()).toBe(false);});
 expect(hook.result.current.hasUnresolvedCheckout()).toBe(true);
 await act(async()=>{expect(await hook.result.current.completeSale()).toBe(false);});
 expect(hook.result.current.hasUnresolvedCheckout()).toBe(true);
 expect(hook.result.current.rawShortageAdvice).toBeNull();
 expect(mocks.preview).not.toHaveBeenCalled();
 expect(hook.result.current.cart).toHaveLength(1);
});
it('does not turn negative-permitted/unsupported or stale preview responses into guidance',async()=>{
 mocks.preview.mockResolvedValueOnce({data:{success:false,error:'STRICT_RAW_SHORTAGE_UNAVAILABLE'},error:null});
 const hook=setup(0,false);
 act(()=>hook.result.current.addToCart(product));
 await waitFor(()=>expect(mocks.preview).toHaveBeenCalledOnce());
 expect(hook.result.current.rawShortageAdvice).toBeNull();
 let finish!:(value:unknown)=>void;
 mocks.preview.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
 act(()=>hook.result.current.addToCart(product));
 await waitFor(()=>expect(mocks.preview).toHaveBeenCalledTimes(2));
 hook.rerender({stock:5});
 act(()=>hook.result.current.addToCart(product));
 await act(async()=>{finish({data:{success:true,preview_only:true,raw_shortage:plan()},error:null});});
 expect(hook.result.current.cart).toHaveLength(1);
 expect(hook.result.current.rawShortageAdvice).toBeNull();
});
