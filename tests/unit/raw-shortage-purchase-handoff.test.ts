import { afterEach, describe, expect, it, vi } from 'vitest';
import { openRawShortagePurchaseWindow, parseRawShortageAdvice, receiveRawShortagePurchaseWindow } from '@/features/trade/services/rawShortagePurchaseDraft';

const owner='11111111-1111-4111-8111-111111111111',branch='22222222-2222-4222-8222-222222222222',
 warehouse='33333333-3333-4333-8333-333333333333',raw='44444444-4444-4444-8444-444444444444',
 unit='55555555-5555-4555-8555-555555555555',operationKey='sale:raw-shortage-fixture';
const plan={complete:true,provenance:'premier_explicit_raw_cart_v1',branch_id:branch,warehouse_id:warehouse,
 observed_at:'2026-12-30T12:30:00Z',shortages:[{raw_material_id:raw,unit_id:unit,required:5,available:3,shortage:2}]};
const refusal={success:false,error:'INSUFFICIENT_RAW_MATERIAL_STOCK',checkout_refused:true,client_operation_key:operationKey,idempotent_replay:false,raw_shortage:plan};
const preview={success:true,preview_only:true,raw_shortage:plan};

class FakeChannel {
 static channels=new Map<string,Set<FakeChannel>>();
 onmessage: ((event:{data:unknown})=>void)|null=null;
 constructor(readonly name:string) {
   const group=FakeChannel.channels.get(name)||new Set<FakeChannel>(); group.add(this);FakeChannel.channels.set(name,group);
 }
 postMessage(data:unknown) {
   for(const peer of FakeChannel.channels.get(this.name)||[]) if(peer!==this) queueMicrotask(()=>peer.onmessage?.({data}));
 }
 close(){FakeChannel.channels.get(this.name)?.delete(this);this.onmessage=null;}
}
afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();FakeChannel.channels.clear();});

describe('strict raw shortage advice handoff',()=>{
 it('distinguishes confirmed rejection from read-only local guard advice and binds exact scope/operation',()=>{
   expect(parseRawShortageAdvice(refusal,{ownerId:owner,branchId:branch,warehouseId:warehouse,source:'checkout_refusal',operationKey})).toMatchObject({source:'checkout_refusal',lines:[{rawMaterialId:raw,unitId:unit,quantity:2}]});
   expect(parseRawShortageAdvice(preview,{ownerId:owner,branchId:branch,warehouseId:warehouse,source:'before_send'})).toMatchObject({source:'before_send'});
   expect(parseRawShortageAdvice(preview,{ownerId:owner,branchId:branch,warehouseId:warehouse,source:'checkout_refusal',operationKey})).toBeNull();
   expect(parseRawShortageAdvice(refusal,{ownerId:owner,branchId:warehouse,warehouseId:warehouse,source:'checkout_refusal',operationKey})).toBeNull();
   for(const candidate of [
     {...refusal,client_operation_key:'other'}, {...refusal,idempotent_replay:true}, {...refusal,error:'TRANSACTION_FAILED'},
     {...refusal,raw_shortage:{...plan,complete:false}}, {...refusal,raw_shortage:{...plan,shortages:[{...plan.shortages[0],unit_id:null}]}},
     {...refusal,raw_shortage:{...plan,shortages:[...plan.shortages,...plan.shortages]}},
   ]) expect(parseRawShortageAdvice(candidate,{ownerId:owner,branchId:branch,warehouseId:warehouse,source:'checkout_refusal',operationKey})).toBeNull();
 });
 it('sends a one-use ephemeral draft only to the same owner and branch, after an explicit popup',async()=>{
   vi.stubGlobal('BroadcastChannel',FakeChannel);
   vi.stubGlobal('crypto',{randomUUID:()=> '66666666-6666-4666-8666-666666666666'});
   const advice=parseRawShortageAdvice(preview,{ownerId:owner,branchId:branch,warehouseId:warehouse,source:'before_send'})!;
   const received=vi.fn();
   const open=vi.spyOn(window,'open').mockImplementation((url)=>{
     const nonce=new URL(String(url)).hash.split('rawShortage=')[1];
     expect(String(url)).not.toContain(raw);
     const receiver=receiveRawShortagePurchaseWindow(nonce,owner,branch,draft=>{received(draft);receiver!.accept();},()=>{});
     return null;
   });
   expect(await openRawShortagePurchaseWindow(advice,()=>true)).toBe(true);
   expect(open).toHaveBeenCalledWith(expect.stringContaining('/purchases?rawShortage='),'_blank','noopener');
   expect(received).toHaveBeenCalledOnce();
   expect(received).toHaveBeenCalledWith(advice);
 });
 it('rejects a different owner or branch without transferring raw lines',async()=>{
   vi.useFakeTimers();
   vi.stubGlobal('BroadcastChannel',FakeChannel);
   vi.stubGlobal('crypto',{randomUUID:()=> '66666666-6666-4666-8666-666666666666'});
   const advice=parseRawShortageAdvice(preview,{ownerId:owner,branchId:branch,warehouseId:warehouse,source:'before_send'})!;
   const received=vi.fn();
   vi.spyOn(window,'open').mockImplementation((url)=>{
     receiveRawShortagePurchaseWindow(new URL(String(url)).hash.split('rawShortage=')[1],owner,warehouse,received,()=>{});
     return null;
   });
   const opening = openRawShortagePurchaseWindow(advice,()=>true);
   await vi.advanceTimersByTimeAsync(30_001);
   expect(await opening).toBe(false);
   expect(received).not.toHaveBeenCalled();
 });
 it('binds the first valid same-nonce recipient once; a second tab cannot receive, accept or reject its draft',async()=>{
   vi.stubGlobal('BroadcastChannel',FakeChannel);
   vi.stubGlobal('crypto',{randomUUID:vi.fn()
     .mockReturnValueOnce('66666666-6666-4666-8666-666666666666')
     .mockReturnValueOnce('77777777-7777-4777-8777-777777777777')
     .mockReturnValueOnce('88888888-8888-4888-8888-888888888888')});
   const advice=parseRawShortageAdvice(preview,{ownerId:owner,branchId:branch,warehouseId:warehouse,source:'before_send'})!;
   const first=vi.fn(), second=vi.fn();
   let firstReceiver:ReturnType<typeof receiveRawShortagePurchaseWindow>=null;
   let secondReceiver:ReturnType<typeof receiveRawShortagePurchaseWindow>=null;
   vi.spyOn(window,'open').mockImplementation((url)=>{
     const nonce=new URL(String(url)).hash.split('rawShortage=')[1];
     // Both ready messages are queued before either receiver accepts.
     firstReceiver=receiveRawShortagePurchaseWindow(nonce,owner,branch,first,()=>{});
     secondReceiver=receiveRawShortagePurchaseWindow(nonce,owner,branch,second,()=>{});
     return null;
   });
   const opening=openRawShortagePurchaseWindow(advice,()=>true);
   const completed=vi.fn();void opening.then(completed);
   await vi.waitFor(()=>expect(first).toHaveBeenCalledOnce());
   expect(first).toHaveBeenCalledWith(advice);
   expect(second).not.toHaveBeenCalled();
   // Ordinary dismissal of the losing tab must not reject the winning draft.
   (secondReceiver as ReturnType<typeof receiveRawShortagePurchaseWindow>)!.accept();
   (secondReceiver as ReturnType<typeof receiveRawShortagePurchaseWindow>)!.reject();
   await Promise.resolve();
   expect(completed).not.toHaveBeenCalled();
   (firstReceiver as ReturnType<typeof receiveRawShortagePurchaseWindow>)!.accept();
   expect(await opening).toBe(true);
   expect(second).not.toHaveBeenCalled();
 });
});
