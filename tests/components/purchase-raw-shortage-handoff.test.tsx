import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openRawShortagePurchaseWindow, type RawShortageAdvice } from '@/features/trade/services/rawShortagePurchaseDraft';

const m=vi.hoisted(()=>({
 owner:'11111111-1111-4111-8111-111111111111',branch:'22222222-2222-4222-8222-222222222222',
 other:'99999999-9999-4999-8999-999999999999',warehouse:'33333333-3333-4333-8333-333333333333',
 rice:'44444444-4444-4444-8444-444444444444',salt:'66666666-6666-4666-8666-666666666666',
 kg:'55555555-5555-4555-8555-555555555555',g:'77777777-7777-4777-8777-777777777777',
 supplier:'88888888-8888-4888-8888-888888888888',
 process:vi.fn(),resolve:vi.fn(),price:vi.fn(),show:vi.fn(),next:vi.fn(), wrongBranch:false,largeCatalog:false,
}));
vi.mock('@/api',()=>{
 const fixtures={
  suppliers:[{id:m.supplier,name:'Vendor',branch_id:m.branch}],
  products:[],
  warehouses:[{id:m.warehouse,name:'Stock warehouse',branch_id:m.branch,is_active:true}],
  raw_materials:[
   {id:m.rice,name:'أرز',code:'R1',branch_id:m.branch,unit_id:m.kg,unit:{name:'kg',symbol:'kg'}},
   {id:m.salt,name:'ملح',code:'S1',branch_id:m.branch,unit_id:m.g,unit:{name:'g',symbol:'g'}},
  ],
  measurement_units:[{id:m.kg,name:'kg',symbol:'kg'},{id:m.g,name:'g',symbol:'g'}],
 };
 function from(table:string){
  const filters:Record<string,unknown>={};
  const resultRows=()=> {
    const rows=(fixtures[table as keyof typeof fixtures]||[]).filter(row=>!filters.branch_id||('branch_id' in row&&row.branch_id===filters.branch_id));
    return table==='raw_materials'&&m.largeCatalog&&filters.branch_id===m.branch
      ? [...Array.from({length:1001},(_,i)=>({id:'fixture-filler-'+i,name:'Filler '+i,code:'F-'+i,branch_id:m.branch,unit_id:m.kg,unit:{name:'kg',symbol:'kg'}})),...rows] : rows;
  };
  const b={select:()=>b,eq:(k:string,v:unknown)=>{filters[k]=v;return b;},order:()=>b,lte:()=>b,limit:()=>b,
   maybeSingle:()=>m.price(),
   range:(from:number,to:number)=>Promise.resolve({data:resultRows().slice(from,to+1),error:null}),
   then:(resolve:(v:unknown)=>unknown)=>Promise.resolve({data:resultRows().slice(0,1000),error:null}).then(resolve)};
  return b;
 }
 return {supabase:{from},trade:{processPurchase:m.process,guardPurchaseSave:(p:{p_action:string})=>p.p_action==='submit'?m.process(p):m.resolve(p),nextDocumentNumber:m.next}};
});
vi.mock('@/context/LanguageContext',()=>({useLanguage:()=>({lang:'ar',t:(key:string)=>key})}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:m.owner,branch_id:m.branch}})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>null}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({branches:[],actionBranchId:m.wrongBranch?m.other:m.branch,loading:false,isAggregate:false,
 selectedBranchIds:[m.wrongBranch?m.other:m.branch],selectedBranchSet:new Set([m.wrongBranch?m.other:m.branch]),scopeKey:m.wrongBranch?m.other:m.branch})}));
vi.mock('@/lib/useHistoryAccess',()=>({useHistoryAccess:()=>({minIso:null})}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/lib/audit',()=>({logAudit:async()=>{}}));
vi.mock('@/lib/permissions',()=>({useCan:()=>((key:string)=>key==='purchases.manage'||key==='purchases.view')}));
vi.mock('@/context/SettingsContext',()=>({useSettings:()=>({effectiveSettings:()=>({currency:'EGP'})})}));
vi.mock('@/hooks/useBranches',()=>({useBranches:()=>({branches:[{id:m.branch,name:'A'},{id:m.other,name:'B'}]})}));
vi.mock('@/hooks/usePaginatedRows',()=>({usePaginatedRows:()=>({rows:[],loading:false,error:null,total:0,hasMore:false,refresh:()=>{},fetchAll:async()=>[]})}));
vi.mock('@/core/guard',()=>({useOperationalGuard:()=>({guardPurchase:()=>true}),PrerequisiteAlertBanner:()=>null,PREREQUISITE_STEPS:{}}));
import { PurchasesPage } from '@/features/trade/pages/PurchasesPage';

class TestChannel {
 static channels=new Map<string,Set<TestChannel>>();
 onmessage:((event:{data:unknown})=>void)|null=null;
 constructor(readonly name:string){const group=TestChannel.channels.get(name)||new Set<TestChannel>();group.add(this);TestChannel.channels.set(name,group);}
 postMessage(data:unknown){for(const peer of TestChannel.channels.get(this.name)||[])if(peer!==this)queueMicrotask(()=>peer.onmessage?.({data}));}
 close(){TestChannel.channels.get(this.name)?.delete(this);this.onmessage=null;}
}
function advice(source:RawShortageAdvice['source']='before_send'):RawShortageAdvice {
 return {ownerId:m.owner,branchId:m.branch,warehouseId:m.warehouse,source,observedAt:'2026-12-30T12:30:00Z',
 lines:[{rawMaterialId:m.rice,unitId:m.kg,quantity:2},{rawMaterialId:m.salt,unitId:m.g,quantity:.75}]};
}
beforeEach(()=>{
 vi.clearAllMocks();localStorage.clear();m.wrongBranch=false;m.largeCatalog=false;
 m.process.mockResolvedValue({data:{status:'posted',invoice_number:'PUR-QA',purchase_id:'purchase'},error:null});
 m.next.mockResolvedValue({data:{success:true,number:'PUR-QA'},error:null});
 m.price.mockResolvedValue({data:{unit_cost:999},error:null});
 vi.stubGlobal('BroadcastChannel',TestChannel);
 vi.stubGlobal('crypto',{randomUUID:()=> 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'});
 vi.spyOn(window,'open').mockImplementation(url=>{
  const destination=new URL(String(url)).hash.slice(1);
  render(<MemoryRouter initialEntries={[destination]}><PurchasesPage /></MemoryRouter>);
  return null;
 });
});
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();TestChannel.channels.clear();localStorage.clear();});
describe('shortage handoff opens one existing authorized purchase invoice',()=>{
 it.each(['before_send','checkout_refusal'] as const)('prefills exact base quantities from %s with no supplier/price/write until explicit save',async(source)=>{
  const opened=openRawShortagePurchaseWindow(advice(source),()=>true);
  const invoice=within(await screen.findByRole('dialog'));
  expect(await opened).toBe(true);
  expect(invoice.getByTestId('purchase-shortage-draft')).toBeInTheDocument();
  expect(invoice.getByLabelText(/supplier/)).toHaveValue('');
  expect(invoice.getByLabelText('warehouse')).toHaveValue(m.warehouse);
  expect(invoice.getByLabelText('warehouse')).toBeDisabled();
  expect(invoice.getByLabelText('quantity 1')).toHaveValue(2);
  expect(invoice.getByLabelText('quantity 2')).toHaveValue(.75);
  expect(invoice.getByLabelText('cost 1')).toHaveValue(null);
  expect(invoice.getByLabelText('cost 2')).toHaveValue(null);
  expect(m.price).not.toHaveBeenCalled();
  expect(m.process).not.toHaveBeenCalled();
  fireEvent.click(invoice.getByRole('button',{name:'save'}));
  await waitFor(()=>expect(m.show).toHaveBeenCalledWith(expect.stringContaining('أدخل سعر الفاتورة يدويًا'),'error'));
  expect(m.process).not.toHaveBeenCalled();
  fireEvent.change(invoice.getByLabelText(/supplier/),{target:{value:m.supplier}});
  fireEvent.change(invoice.getByLabelText('cost 1'),{target:{value:'12.5'}});
  fireEvent.change(invoice.getByLabelText('cost 2'),{target:{value:'0'}});
  fireEvent.click(invoice.getByRole('button',{name:'save'}));
  await waitFor(()=>expect(m.process).toHaveBeenCalledWith(expect.objectContaining({p_branch_id:m.branch,p_input:expect.objectContaining({
   supplier_id:m.supplier,warehouse_id:m.warehouse,total:25,items:[
    {raw_material_id:m.rice,unit_name:'kg',quantity:2,unit_cost:12.5},
    {raw_material_id:m.salt,unit_name:'جم',quantity:.75,unit_cost:0},
   ],
  })})));
  expect(m.process).toHaveBeenCalledOnce();
 });
 it('loads all pages so a valid shortage beyond the REST row cap still opens one complete draft',async()=>{
  m.largeCatalog=true;
  const opened=openRawShortagePurchaseWindow(advice(),()=>true);
  expect(await opened).toBe(true);
  const invoice=within(await screen.findByRole('dialog'));
  expect(invoice.getByTestId('purchase-shortage-draft')).toBeInTheDocument();
  expect(invoice.getByLabelText('quantity 1')).toHaveValue(2);
  expect(invoice.getByLabelText('quantity 2')).toHaveValue(.75);
  expect(m.process).not.toHaveBeenCalled();expect(m.next).not.toHaveBeenCalled();expect(m.price).not.toHaveBeenCalled();
 });
 it('cancels the complete draft without allocating an invoice or creating purchases',async()=>{
  const opened=openRawShortagePurchaseWindow(advice(),()=>true);
  const invoice=within(await screen.findByRole('dialog'));
  expect(await opened).toBe(true);
  fireEvent.click(invoice.getByRole('button',{name:'cancel'}));
  await waitFor(()=>expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(m.next).not.toHaveBeenCalled();expect(m.process).not.toHaveBeenCalled();
 });
 it('rejects an unknown measurement unit as a whole and does not open or write a partial draft',async()=>{
  const seed=advice();seed.lines[1].unitId=m.kg;
  expect(await openRawShortagePurchaseWindow(seed,()=>true)).toBe(false);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(m.process).not.toHaveBeenCalled();expect(m.next).not.toHaveBeenCalled();
 });
 it('does not transfer or open a different branch draft',async()=>{
  vi.useFakeTimers();
  m.wrongBranch=true;
  const opening=openRawShortagePurchaseWindow(advice(),()=>true);
  await act(async()=>{await vi.advanceTimersByTimeAsync(30_001);});
  expect(await opening).toBe(false);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();expect(m.process).not.toHaveBeenCalled();
 });
});
