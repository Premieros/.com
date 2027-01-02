import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {Category} from '@/lib/types';
import {persistPendingManualBatch,readPendingManualBatch} from '@/features/catalog/manualProductBatch';
import {ManualProductBatchDialog} from '@/features/catalog/components/ManualProductBatchDialog';
const mocks=vi.hoisted(()=>({actor:'operator',role:'super_admin',state:vi.fn(),audit:vi.fn(),enable:vi.fn(),save:vi.fn()}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:mocks.actor,role:mocks.role}})}));
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'ar'})}));
vi.mock('@/api',()=>({catalog:{getPosBarcodeGuardState:mocks.state,auditPosBarcodeGuard:mocks.audit,enablePosBarcodeGuard:mocks.enable,createManualProductBatch:mocks.save}}));
const branch='branch-a',zero={branch_id:branch,enabled:false,cross_product_conflicts:0,same_product_unit_conflicts:0,historical_reservation_conflicts:0};
const view=()=>render(<ManualProductBatchDialog branchId={branch} branchName="الفرع المحدد" categories={[{id:'cat',branch_id:branch,name:'مشروبات'} as Category]} isScopeAllowed={()=>true} onClose={()=>{}} onSaved={()=>{}}/>);
describe('branch barcode adoption in manual-product dialog',()=>{
 beforeEach(()=>{sessionStorage.clear();vi.clearAllMocks();mocks.actor='operator';mocks.role='super_admin';mocks.state.mockResolvedValue({data:{branch_id:branch,enabled:false},error:null});mocks.audit.mockResolvedValue({data:zero,error:null});mocks.enable.mockResolvedValue({data:{...zero,success:true,enabled:true},error:null});});
 afterEach(cleanup);
 it('owner sees branch-specific actionable gate, cannot approve or save',async()=>{
  mocks.role='owner';view();await screen.findByText(/اطلب من مسؤول النظام/);
  expect(screen.queryByRole('button',{name:'مراجعة الأكواد'})).not.toBeInTheDocument();
  expect(screen.getByRole('button',{name:'حفظ كل الأصناف'})).toBeDisabled();
  expect(mocks.enable).not.toHaveBeenCalled();expect(mocks.save).not.toHaveBeenCalled();
 });
 it('superadmin must audit; conflicting counts block adoption; separate explicit click after zero audit',async()=>{
  mocks.audit.mockResolvedValueOnce({data:{...zero,cross_product_conflicts:1},error:null});
  view();const audit=await screen.findByRole('button',{name:'مراجعة الأكواد'});
  expect(screen.queryByRole('button',{name:'اعتمد تفعيل الحماية لهذا الفرع'})).not.toBeInTheDocument();
  fireEvent.click(audit);await screen.findByText(/تعارض أصناف/);
  expect(screen.queryByRole('button',{name:'اعتمد تفعيل الحماية لهذا الفرع'})).not.toBeInTheDocument();
  expect(mocks.enable).not.toHaveBeenCalled();
  fireEvent.click(audit);
  const confirm=await screen.findByRole('button',{name:'اعتمد تفعيل الحماية لهذا الفرع'});
  expect(mocks.enable).not.toHaveBeenCalled();fireEvent.click(confirm);
  await waitFor(()=>expect(screen.queryByTestId('barcode-guard-control')).not.toBeInTheDocument());
  expect(mocks.enable).toHaveBeenCalledTimes(1);expect(mocks.enable).toHaveBeenCalledWith({p_branch_id:branch,p_confirm_branch_id:branch,p_confirmation:'ENABLE_POS_BARCODE_GUARD'});
  expect(mocks.save).not.toHaveBeenCalled(); // activation never creates an item
 });
 it('wrong-branch or uncertain enable reply does not claim activation',async()=>{
  mocks.enable.mockResolvedValue({data:{...zero,branch_id:'branch-b',success:true,enabled:true},error:null});
  view();fireEvent.click(await screen.findByRole('button',{name:'مراجعة الأكواد'}));
  fireEvent.click(await screen.findByRole('button',{name:'اعتمد تفعيل الحماية لهذا الفرع'}));
  await screen.findByText(/تعذر تأكيد النتيجة/);
  expect(screen.getByRole('button',{name:'حفظ كل الأصناف'})).toBeDisabled();
  expect(mocks.save).not.toHaveBeenCalled();
 });

 it('retires old operator form and late save callbacks without losing their scoped receipt',async()=>{
 const requestId='10000000-0000-0000-0000-000000000001',rows=[{name:'Previous operator item',price:'4',categoryId:'cat',barcode:'00017'}];
 expect(persistPendingManualBatch('operator',branch,{requestId,rows})).toBe(true);
 mocks.state.mockResolvedValue({data:{branch_id:branch,enabled:true},error:null});
 let finish!:(value:unknown)=>void;
 mocks.save.mockImplementationOnce(()=>new Promise(resolve=>finish=resolve));
 const onSaved=vi.fn();
 const element=()=> <ManualProductBatchDialog branchId={branch} branchName="الفرع المحدد"
   categories={[{id:'cat',branch_id:branch,name:'مشروبات'} as Category]} isScopeAllowed={()=>true} onClose={()=>{}} onSaved={onSaved}/>;
 const view=render(element());
 expect(screen.getByDisplayValue('Previous operator item')).toBeVisible();
 const retry=await screen.findByRole('button',{name:'تحقق من المحاولة'});
 fireEvent.click(retry);
 expect(mocks.save).toHaveBeenCalledWith({p_branch_id:branch,p_request_id:requestId,p_rows:[{name:'Previous operator item',price:4,category_id:'cat',barcode:'00017'}]});
 mocks.actor='other-operator';view.rerender(element());
 expect(screen.queryByDisplayValue('Previous operator item')).not.toBeInTheDocument();
 expect(screen.getByRole('button',{name:'حفظ كل الأصناف'})).toBeDisabled();
 await act(async()=>finish({data:{success:true,request_id:requestId,rows:[{product_id:'product-1',barcode:'00017'}]},error:null}));
 expect(onSaved).not.toHaveBeenCalled();
 expect(readPendingManualBatch('operator',branch)).toBeNull();
 expect(readPendingManualBatch('other-operator',branch)).toBeNull();
 expect(screen.queryByText(/تم حفظ/)).not.toBeInTheDocument();
});
});
