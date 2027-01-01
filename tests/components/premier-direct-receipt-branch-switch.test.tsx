import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Product } from '@/lib/types';
const mocks=vi.hoisted(()=>({show:vi.fn(),charge:vi.fn(),createOrder:vi.fn(),sendKitchen:vi.fn(),build:vi.fn(),print:vi.fn()}));
vi.mock('@/api',()=>({supabase:{},floorPlan:{createOrder:mocks.createOrder}}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'en',t:(key:string)=>key})}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'fixture-user',is_active:true},session:{user:{id:'fixture-user'}}})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:mocks.show})}));
vi.mock('@/lib/audit',()=>({logAudit:vi.fn()}));
vi.mock('@/features/pos/services/posOrders',()=>({fetchOrderForWorkspace:vi.fn()}));
vi.mock('@/features/qr/service',()=>({qrError:vi.fn()}));
vi.mock('@/features/pos/services/kitchen',()=>({sendOrderToKitchen:mocks.sendKitchen}));
vi.mock('@/features/pos/services/cloudPrint',()=>({enqueueCloudOpenOrderPrint:vi.fn()}));
vi.mock('@/features/pos/services/desktopPrint',()=>({receiptPrintFailureMessage:(code:string)=>code,supportsDesktopQueue:()=>false}));
vi.mock('@/features/pos/services/printMode',()=>({isCloudPrintConfiguredForBranch:()=>false}));
vi.mock('@/features/pos/services/localPrintAgent',()=>({isRunningInElectron:()=>false}));
vi.mock('@/features/pos/services/portablePrint',()=>({portableBridge:()=>null}));
vi.mock('@/features/pos/services/payment',()=>({fetchBranchWarehouseId:vi.fn().mockResolvedValue('fixture-wh'),nextInvoiceNumber:vi.fn().mockResolvedValue('INV-A'),createSaleOperationKey:()=> 'fixture-op',processSaleForOrder:mocks.charge}));
vi.mock('@/features/pos/services/checkoutAttempt',()=>({browserCheckoutStorage:()=>null,checkoutAttemptStorageKey:()=> 'fixture',checkoutRejectionConfirmsNoSale:()=>false,clearCheckoutAttempt:vi.fn(),getOrCreateCheckoutAttempt:()=>({operationKey:'fixture-op'}),hasStoredCheckoutAttempt:()=>false}));
vi.mock('@/features/trade/services/rawShortagePurchaseDraft',()=>({parseRawShortageAdvice:vi.fn()}));
vi.mock('@/features/pos/utils/printing',()=>({
  customerReceiptWidthMm:()=>80,buildReceiptHtml:mocks.build,sendAuthorizedCustomerReceipt:mocks.print,
  ReceiptPrintApprovalError:class extends Error{},printOpenReceiptLocally:vi.fn(),buildReceiptFixedTemplate:vi.fn(),buildReceiptThermalText:vi.fn(),enqueueAutomaticReceiptPrint:vi.fn(),printPosKitchenTicket:vi.fn(),EXPLICIT_PRINT_REQUIRED:'EXPLICIT_PRINT_REQUIRED',
}));
import {usePosOrder,type UsePosOrderInput} from '@/features/pos/hooks/usePosOrderBase';
const product={id:'fixture-product',name:'Fixture',sale_price:10} as Product;
const a={branchId:'fixture-a',branchName:'Fixture A',orderId:null,customers:[],products:[product],stockMap:{'fixture-product':10},activeShift:{id:'fixture-shift'},effSettings:{receipt_auto_print:false,customerReceiptLayout:'thermal',currency:'EGP'}} as unknown as UsePosOrderInput;
const b={...a,branchId:'fixture-b',branchName:'Fixture B'};
beforeEach(()=>{
  vi.clearAllMocks();
  mocks.charge.mockResolvedValue({result:{success:true,sale_id:'fixture-sale-a',invoice_number:'INV-A'},error:null});
  mocks.build.mockResolvedValue('synthetic-receipt');mocks.print.mockResolvedValue({success:true});
});
afterEach(cleanup);
async function sale(view:ReturnType<typeof renderHook<ReturnType<typeof usePosOrder>,UsePosOrderInput>>){
  act(()=>view.result.current.addToCart(product));
  act(()=>view.result.current.setPaidAmount(10));
  await act(async()=>{expect(await view.result.current.completeSale()).toBe(true);});
}
it('retains direct receipt across same-branch workspace reset for legitimate explicit print',async()=>{
  const view=renderHook(usePosOrder,{initialProps:a});
  await sale(view);
  expect(view.result.current.lastReceipt?.invoice).toBe('INV-A');
  act(()=>view.result.current.resetWorkspace());
  expect(view.result.current.lastReceipt?.invoice).toBe('INV-A');
  await act(async()=>{await view.result.current.printReceipt();});
  expect(mocks.print).toHaveBeenCalledOnce();expect(mocks.charge).toHaveBeenCalledOnce();
});
it('retires direct receipt when the same fixture operator changes branch and does not revive it on return',async()=>{
  const view=renderHook(usePosOrder,{initialProps:a});
  await sale(view);
  expect(view.result.current.lastReceipt?.invoice).toBe('INV-A');
  view.rerender(b);
  expect(view.result.current.lastReceipt).toBeNull();
  expect(view.result.current.receiptSaleId).toBeNull();
  await act(async()=>{await view.result.current.printReceipt();});
  expect(mocks.build).not.toHaveBeenCalled();expect(mocks.print).not.toHaveBeenCalled();
  view.rerender(a);
  expect(view.result.current.lastReceipt).toBeNull();
  expect(mocks.charge).toHaveBeenCalledOnce();
});

it('does not dispatch a delayed direct receipt after ordinary branch selection changes',async()=>{
  const view=renderHook(usePosOrder,{initialProps:a});
  await sale(view);
  let finish!: (html:string)=>void;
  mocks.build.mockImplementationOnce(()=>new Promise<string>(r=>{finish=r;}));
  let pending!:Promise<void>;
  act(()=>{pending=view.result.current.printReceipt();});
  view.rerender(b);view.rerender(a);
  await act(async()=>{finish('synthetic receipt');await pending;});
  expect(mocks.print).not.toHaveBeenCalled();
  expect(view.result.current.lastReceipt).toBeNull();
  expect(mocks.charge).toHaveBeenCalledOnce();
});

it('keeps the explicitly known send-kitchen permission refusal code alongside the existing localized toast',async()=>{
  const view=renderHook(usePosOrder,{initialProps:a});
  act(()=>view.result.current.addToCart(product));
  mocks.createOrder.mockResolvedValueOnce({data:{success:true,order_id:'fixture-order',order_number:'ORDER-1'},error:null});
  mocks.sendKitchen.mockResolvedValueOnce({success:false,error:'PERMISSION_DENIED',permission:'pos.send_kitchen'});
  await act(async()=>{expect(await view.result.current.sendToKitchen()).toBe(false);});
  expect(mocks.sendKitchen).toHaveBeenCalledOnce();
  expect(mocks.show).toHaveBeenCalledWith('This user does not have Send to Kitchen permission.','error','PERMISSION_DENIED');
  expect(mocks.charge).not.toHaveBeenCalled();
});
it('retains known station-configuration refusal code and existing guard/message without trying payment or dispatch again',async()=>{
  const view=renderHook(usePosOrder,{initialProps:a});
  act(()=>view.result.current.addToCart(product));
  mocks.createOrder.mockResolvedValueOnce({data:{success:true,order_id:'fixture-order',order_number:'ORDER-1'},error:null});
  mocks.sendKitchen.mockResolvedValueOnce({success:false,error:'KITCHEN_STATION_NOT_CONFIGURED'});
  await act(async()=>{expect(await view.result.current.sendToKitchen()).toBe(false);});
  expect(mocks.sendKitchen).toHaveBeenCalledOnce();
  expect(mocks.show).toHaveBeenCalledWith(expect.stringContaining('no valid prep station'),'error','KITCHEN_STATION_NOT_CONFIGURED');
  expect(mocks.charge).not.toHaveBeenCalled();
});

it('retains direct sale known refusal when the existing visible detail has precedence',async()=>{
 const view=renderHook(usePosOrder,{initialProps:a});
 act(()=>view.result.current.addToCart(product));
 act(()=>view.result.current.setPaidAmount(10));
 mocks.charge.mockResolvedValueOnce({result:{success:false,error:'PERMISSION_DENIED',detail:'PERMISSION_DENIED: pos.payment.take'},error:null});
 await act(async()=>{expect(await view.result.current.completeSale()).toBe(false);});
 expect(mocks.charge).toHaveBeenCalledOnce();
 expect(mocks.show).toHaveBeenCalledWith('PERMISSION_DENIED: pos.payment.take','error','PERMISSION_DENIED');
 expect(view.result.current.lastReceipt).toBeNull();
 expect(mocks.print).not.toHaveBeenCalled();
});
