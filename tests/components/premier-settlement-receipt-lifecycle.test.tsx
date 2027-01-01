import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  base: {} as { cart: Array<{product:{id:string;name:string};quantity:number}>; activeOrderId: string|null; [key:string]: unknown }, show: vi.fn(), build: vi.fn(), print: vi.fn(), basePrint: vi.fn(), directSale: vi.fn(),
  charge: vi.fn(), review: vi.fn(), canPrint: true,
  ApprovalError: class extends Error { constructor(public code: string, message: string) { super(message); } },
}));
vi.mock('@/api', () => ({ supabase: {} }));
vi.mock('@/context/LanguageContext', () => ({ useLanguage: () => ({lang:'en',t:(k:string)=>k}) }));
vi.mock('@/context/AuthContext', () => ({ useAuth: () => ({user:{id:'fixture-user'}}) }));
vi.mock('@/components/Toast', () => ({ useToast: () => ({show:mocks.show}) }));
vi.mock('@/features/pos/hooks/usePosOrderBase', () => ({usePosOrder:()=>mocks.base}));
vi.mock('@/features/pos/hooks/usePosPermissions', () => ({usePosPermissions:()=>({canPrint:mocks.canPrint,canEditOrder:false})}));
vi.mock('@/features/pos/hooks/useScopedSettlementPreview', () => ({useScopedSettlementPreview:()=>({preview:null,load:mocks.review,isCurrent:()=>true,clear:vi.fn()})}));
vi.mock('@/features/pos/services/payment',()=>({fetchBranchWarehouseId:vi.fn().mockResolvedValue(null),nextInvoiceNumber:vi.fn().mockResolvedValue('OLD-1'),createSaleOperationKey:()=> 'fixture-operation',processSaleForOrder:mocks.charge}));
vi.mock('@/core/offline/warehouseBinding',()=>({getPinnedSaleWarehouse:vi.fn()}));
vi.mock('@/core/repositories/warehouseSnapshotRefresh',()=>({refreshVerifiedWarehouseStock:vi.fn()}));
vi.mock('@/features/pos/services/checkoutAttempt',()=>({browserCheckoutStorage:()=>null,checkoutAttemptStorageKey:()=> 'fixture',checkoutRejectionConfirmsNoSale:()=>false,clearCheckoutAttempt:vi.fn(),getOrCreateCheckoutAttempt:()=>({operationKey:'fixture-op'}),hasStoredCheckoutAttempt:()=>false}));
vi.mock('@/features/pos/utils/printing',()=>({
  customerReceiptWidthMm:()=>80,buildReceiptHtml:mocks.build,sendAuthorizedCustomerReceipt:mocks.print,
  ReceiptPrintApprovalError:mocks.ApprovalError,printOpenReceiptLocally:vi.fn(),buildReceiptFixedTemplate:vi.fn(),buildReceiptThermalText:vi.fn(),enqueueAutomaticReceiptPrint:vi.fn(),EXPLICIT_PRINT_REQUIRED:'EXPLICIT_PRINT_REQUIRED',
}));
vi.mock('@/features/pos/services/cloudPrint',()=>({enqueueCloudOpenOrderPrint:vi.fn()}));
vi.mock('@/features/pos/services/desktopPrint',()=>({receiptPrintFailureMessage:(code:string)=>code,supportsDesktopQueue:()=>false}));
vi.mock('@/features/pos/services/printMode',()=>({isCloudPrintConfiguredForBranch:()=>false}));
import { usePosOrder, type UsePosOrderInput } from '@/features/pos/hooks/usePosOrder';
const input = {branchId:'fixture-branch',branchName:'Fixture',orderId:'fixture-order',customers:[],products:[],stockMap:{},activeShift:{id:'fixture-shift'},effSettings:{receipt_auto_print:false,customerReceiptLayout:'thermal'}} as unknown as UsePosOrderInput;
const entry = {product:{id:'fixture-item',name:'Item'},quantity:1};
async function completed() {
  const view=renderHook(()=>usePosOrder(input));
  await act(async()=>{expect(await view.result.current.completeSale()).toBe(true);});
  expect(view.result.current.lastReceipt?.invoice).toBe('OLD-1');
  expect(mocks.charge).toHaveBeenCalledOnce();
  mocks.show.mockClear();
  return view;
}
beforeEach(()=>{
  vi.clearAllMocks(); mocks.canPrint=true;
  mocks.base={cart:[entry],lastReceipt:null,receiptSaleId:null,completeSale:mocks.directSale,activeOrderId:'fixture-order',activeOrderNumber:'ORDER-1',orderLoading:false,mutationLockRef:{current:false},orderType:'takeaway',tableId:null,customerId:'',paidAmount:10,total:10,discountType:'amount',paymentMethod:'cash',setCheckoutOpen:vi.fn(),setPaidAmount:vi.fn(),resetWorkspace:()=>{mocks.base.activeOrderId=null;mocks.base.cart=[];},printReceipt:mocks.basePrint,closeReceipt:vi.fn(),hasUnresolvedCheckout:()=>false};
  mocks.review.mockResolvedValue({preview:{has_payable_items:true,warehouse_id:'fixture-wh',items:[{product_id:'fixture-item',quantity:1,unit_price:10,total:10}],subtotal:10,discount_amount:0,tax_amount:0,total:10,delivery_fee_amount:0},error:null});
  mocks.directSale.mockResolvedValue(false);
  mocks.charge.mockResolvedValue({result:{success:true,order_completed:true,sale_id:'fixture-sale',invoice_number:'OLD-1'},error:null});
  mocks.build.mockResolvedValue('fixture-receipt'); mocks.print.mockResolvedValue({success:true}); mocks.basePrint.mockResolvedValue(undefined);
});
afterEach(cleanup);
describe('Premier linked-settlement receipt toolbar lifecycle',()=>{
  it('prints the settled receipt from an empty workspace without collecting again', async()=>{
    const view=await completed();
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.build).toHaveBeenCalledWith(expect.objectContaining({invoice:'OLD-1'}),input.effSettings,'en',false);
    expect(mocks.print).toHaveBeenCalledOnce();expect(mocks.charge).toHaveBeenCalledOnce();
  });
  it('routes a new unpersisted cart through the existing open-check path, not the previous receipt',async()=>{
    const view=await completed();
    act(()=>{view.result.current.closeReceipt();});
    mocks.base.cart=[{...entry,product:{id:'new-item',name:'New'}}]; view.rerender();
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.basePrint).toHaveBeenCalledOnce();expect(mocks.build).not.toHaveBeenCalled();expect(mocks.print).not.toHaveBeenCalled();expect(mocks.charge).toHaveBeenCalledOnce();
  });
  it('does not leak a pending reprint approval rejection from the toolbar promise',async()=>{
    const view=await completed();
    mocks.build.mockRejectedValueOnce(new mocks.ApprovalError('REPRINT_APPROVAL_PENDING','approval pending'));
    await act(async()=>{await expect(view.result.current.printReceipt()).resolves.toBeUndefined();});
    expect(mocks.show).toHaveBeenCalledWith(expect.stringContaining('manager'),'success');expect(mocks.print).not.toHaveBeenCalled();expect(mocks.charge).toHaveBeenCalledOnce();
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.print).toHaveBeenCalledOnce(); expect(mocks.charge).toHaveBeenCalledOnce();
  });
  it('cannot send two simultaneous print invocations for the same paid receipt',async()=>{
    const view=await completed();
    let finish!: (html:string)=>void;
    mocks.build.mockImplementationOnce(()=>new Promise<string>(r=>{finish=r;}));
    await act(async()=>{
      const first=view.result.current.printReceipt();
      const second=view.result.current.printReceipt();
      finish('receipt'); await Promise.all([first,second]);
    });
    expect(mocks.build).toHaveBeenCalledOnce();expect(mocks.print).toHaveBeenCalledOnce();expect(mocks.charge).toHaveBeenCalledOnce();
  });
  it('preserves the existing denial and unconfirmed output paths',async()=>{
    const view=await completed();
    mocks.canPrint=false; view.rerender();
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.print).not.toHaveBeenCalled();
    mocks.canPrint=true;view.rerender(); mocks.print.mockResolvedValueOnce({success:false,error:'BROWSER_PRINT_BLOCKED'});
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.show).toHaveBeenCalledWith('BROWSER_PRINT_BLOCKED','warning');expect(mocks.charge).toHaveBeenCalledOnce();
  });
});

describe('Premier receipt chronology after linked then direct sale',()=>{
  const newer = { invoice:'NEW-2',saleId:'fixture-direct-sale' };
  async function startDirect(view:Awaited<ReturnType<typeof completed>>) {
    act(()=>{view.result.current.closeReceipt();});
    mocks.base.cart=[{...entry,product:{id:'next-item',name:'Next'}}];view.rerender();
  }
  it('a new linked receipt supersedes a pre-existing direct receipt instead of treating it as new', async()=>{
    mocks.base.lastReceipt={invoice:'OLDER-0',saleId:'older-direct-sale'};
    const view=await completed();
    expect(view.result.current.lastReceipt?.invoice).toBe('OLD-1');
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.build).toHaveBeenCalledWith(expect.objectContaining({invoice:'OLD-1'}),input.effSettings,'en',false);
    expect(mocks.charge).toHaveBeenCalledOnce();
  });
  it('a confirmed newer direct receipt supersedes the former linked receipt on screen and explicit print',async()=>{
    const view=await completed(); await startDirect(view);
    mocks.directSale.mockImplementationOnce(async()=>{
      mocks.base.lastReceipt=newer;mocks.base.receiptSaleId=newer.saleId;mocks.base.cart=[];
      return true;
    });
    await act(async()=>{expect(await view.result.current.completeSale()).toBe(true);});
    view.rerender();
    expect(view.result.current.lastReceipt?.invoice).toBe('NEW-2');
    expect(view.result.current.receiptSaleId).toBe(newer.saleId);
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.basePrint).toHaveBeenCalledOnce();expect(mocks.build).not.toHaveBeenCalled();expect(mocks.charge).toHaveBeenCalledOnce();expect(mocks.directSale).toHaveBeenCalledOnce();
  });
  it('does not replace the confirmed linked receipt after a rejected direct sale',async()=>{
    const view=await completed();await startDirect(view);
    await act(async()=>{expect(await view.result.current.completeSale()).toBe(false);});
    mocks.base.cart=[];view.rerender();
    expect(view.result.current.lastReceipt?.invoice).toBe('OLD-1');
    await act(async()=>{await view.result.current.printReceipt();});
    expect(mocks.build).toHaveBeenCalledWith(expect.objectContaining({invoice:'OLD-1'}),input.effSettings,'en',false);
    expect(mocks.charge).toHaveBeenCalledOnce();
  });
  it('the new confirmed direct receipt is visible before its optional printer side effect completes',async()=>{
    const view=await completed();await startDirect(view);
    let finish!: (value:boolean)=>void;
    mocks.directSale.mockImplementationOnce(()=>{
      mocks.base.lastReceipt=newer;mocks.base.receiptSaleId=newer.saleId;mocks.base.cart=[];
      return new Promise<boolean>(r=>{finish=r;});
    });
    let pending!:Promise<boolean>;
    act(()=>{pending=view.result.current.completeSale();});
    view.rerender();
    // Complete the pending fixture even when an assertion against the old code fails.
    const observed=view.result.current.lastReceipt?.invoice;
    const observedId=view.result.current.receiptSaleId;
    await act(async()=>{finish(true);await pending;});
    expect(observed).toBe('NEW-2');expect(observedId).toBe(newer.saleId);
  });
});

it('retires linked receipt after ordinary authorized branch selection without replay on returning', async()=>{
  const view=renderHook(({props})=>usePosOrder(props),{initialProps:{props:input}});
  await act(async()=>{expect(await view.result.current.completeSale()).toBe(true);});
  expect(view.result.current.lastReceipt?.invoice).toBe('OLD-1');
  // Same fixture operator, two ordinary branch choices; no external request.
  const other={...input,branchId:'other-fixture-branch',branchName:'Other fixture'};
  view.rerender({props:other});
  expect(view.result.current.lastReceipt).toBeNull();
  expect(view.result.current.receiptSaleId).toBeNull();
  await act(async()=>{await view.result.current.printReceipt();});
  expect(mocks.build).not.toHaveBeenCalled();expect(mocks.print).not.toHaveBeenCalled();
  view.rerender({props:input});
  expect(view.result.current.lastReceipt).toBeNull();
  expect(mocks.charge).toHaveBeenCalledOnce();
});

it('does not dispatch a delayed linked receipt after the fixture branch selection changes',async()=>{
  const view=renderHook(({props})=>usePosOrder(props),{initialProps:{props:input}});
  await act(async()=>{expect(await view.result.current.completeSale()).toBe(true);});
  let finish!: (html:string)=>void;
  mocks.build.mockImplementationOnce(()=>new Promise<string>(r=>{finish=r;}));
  let pending!:Promise<void>;
  act(()=>{pending=view.result.current.printReceipt();});
  view.rerender({props:{...input,branchId:'other-fixture-branch',branchName:'Other fixture'}});
  view.rerender({props:input});
  await act(async()=>{finish('synthetic receipt');await pending;});
  expect(mocks.print).not.toHaveBeenCalled();
  expect(view.result.current.lastReceipt).toBeNull();
  expect(mocks.charge).toHaveBeenCalledOnce();
});
