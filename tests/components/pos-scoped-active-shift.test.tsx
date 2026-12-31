import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const m=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('@/api',()=>({pos:{getActiveShift:m.read}}));
import { useScopedActiveShift, useScopedShiftModalIntent } from '@/features/pos/hooks/useScopedActiveShift';

const open=(id:string,expected=0)=>({data:{open:true,shift:{id,expected,opening_amount:0,opened_at:'2026-12-30T08:00:00Z'}},error:null});
const closed={data:{open:false},error:null};
const deferred=()=>{let resolve!:(value:unknown)=>void;let reject!:(error:unknown)=>void;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
beforeEach(()=>m.read.mockReset());

describe('scoped current shift read for the POS entry',()=>{
 it('ignores an old branch reply while the new branch is pending and only exposes the newer verified shift',async()=>{
  const a=deferred(),b=deferred();
  m.read.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise);
  const view=renderHook(({actor,branch}:{actor:string;branch:string})=>useScopedActiveShift(actor,branch,true,'session'),{initialProps:{actor:'owner',branch:'a'}});
  await waitFor(()=>expect(m.read).toHaveBeenCalledWith({p_branch_id:'a'}));
  view.rerender({actor:'owner',branch:'b'});
  expect(view.result.current.activeShift).toBeNull();expect(view.result.current.shiftChecked).toBe(false);
  await act(async()=>{a.resolve(open('old-a',33));});
  expect(view.result.current.activeShift).toBeNull();expect(view.result.current.shiftChecked).toBe(false);
  await act(async()=>{b.resolve(open('new-b',0));});
  expect(view.result.current.activeShift?.id).toBe('new-b');expect(view.result.current.activeShift?.expected).toBe(0);expect(view.result.current.shiftChecked).toBe(true);
 });
 it('retires previous same branch response after A→B→A and actor/session replacement',async()=>{
  const a=deferred(),b=deferred(),a2=deferred(),actor=deferred();
  m.read.mockReturnValueOnce(a.promise).mockReturnValueOnce(b.promise).mockReturnValueOnce(a2.promise).mockReturnValueOnce(actor.promise);
  const view=renderHook(({owner,branch,session})=>useScopedActiveShift(owner,branch,true,session),{initialProps:{owner:'one',branch:'a',session:'first'}});
  view.rerender({owner:'one',branch:'b',session:'first'});view.rerender({owner:'one',branch:'a',session:'first'});
  await act(async()=>{a.resolve(open('retired-a'));b.resolve(closed);});
  expect(view.result.current.shiftChecked).toBe(false);
  await act(async()=>{a2.resolve(open('current-a'));});
  expect(view.result.current.activeShift?.id).toBe('current-a');
  view.rerender({owner:'two',branch:'a',session:'second'});
  expect(view.result.current.activeShift).toBeNull();expect(view.result.current.shiftChecked).toBe(false);
  await act(async()=>{actor.resolve(closed);});
  expect(view.result.current.activeShift).toBeNull();expect(view.result.current.shiftChecked).toBe(true);expect(view.result.current.shiftStatusError).toBe(false);
 });
 it('never labels returned errors, rejected reads or malformed success as no open shift; explicit retry verifies closed/open',async()=>{
  m.read.mockResolvedValueOnce({data:{open:false},error:{message:'fixture timeout'}})
    .mockRejectedValueOnce(new Error('fixture network'))
    .mockResolvedValueOnce({data:{open:true,shift:{id:'missing-fields'}},error:null})
    .mockResolvedValueOnce({data:{success:false,open:false},error:null})
    .mockResolvedValueOnce(closed).mockResolvedValueOnce(open('verified'));
  const view=renderHook(()=>useScopedActiveShift('owner','a',true));
  await waitFor(()=>expect(view.result.current.shiftStatusError).toBe(true));
  for(let i=0;i<3;i++){
   expect(view.result.current.shiftChecked).toBe(false);expect(view.result.current.activeShift).toBeNull();
   await act(async()=>{await view.result.current.refresh();});
   expect(view.result.current.shiftStatusError).toBe(true);
  }
  await act(async()=>{await view.result.current.refresh();});
  expect(view.result.current.shiftChecked).toBe(true);expect(view.result.current.activeShift).toBeNull();expect(view.result.current.shiftStatusError).toBe(false);
  await act(async()=>{await view.result.current.refresh();});
  expect(view.result.current.activeShift?.id).toBe('verified');expect(view.result.current.shiftChecked).toBe(true);
 });
 it('an older same-scope manual retry response cannot replace the latest, and shiftless branches remain eligible without reads',async()=>{
  const first=deferred(),retry=deferred();m.read.mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise);
  const view=renderHook(({required})=>useScopedActiveShift('owner','a',required),{initialProps:{required:true}});
  let p:Promise<void>;act(()=>{p=view.result.current.refresh();});
  await act(async()=>{retry.resolve(closed);await p!;});
  await act(async()=>{first.resolve(open('stale'));});
  expect(view.result.current.shiftChecked).toBe(true);expect(view.result.current.activeShift).toBeNull();
  view.rerender({required:false});
  expect(view.result.current.shiftChecked).toBe(true);expect(view.result.current.activeShift).toBeNull();
  expect(m.read).toHaveBeenCalledTimes(2);
 });
});

describe('manual shift dialog intent',()=>{
 it('requires fresh click after A→B→A, actor/session, shift, permission and pending transitions',()=>{
  const initial={actor:'owner',branch:'a',session:'one',shift:'shift-a' as string|undefined,allowed:true};
  const view=renderHook(p=>useScopedShiftModalIntent(p.actor,p.branch,p.session,p.shift,p.allowed),{initialProps:initial});
  const click=()=>act(()=>view.result.current.open());
  const verifyRetired=(next:typeof initial)=>{view.rerender(next);expect(view.result.current.isOpen).toBe(false);};
  click();expect(view.result.current.isOpen).toBe(true);
  verifyRetired({...initial,branch:'b',shift:'shift-b'});verifyRetired(initial);
  click();expect(view.result.current.isOpen).toBe(true);
  verifyRetired({...initial,shift:undefined});verifyRetired(initial);
  click();verifyRetired({...initial,shift:'new-shift'});verifyRetired({...initial,actor:'other',session:'two'});
  click();expect(view.result.current.isOpen).toBe(true);
  verifyRetired({...initial,actor:'other',session:'two',allowed:false});verifyRetired(initial);
  click();expect(view.result.current.isOpen).toBe(true);
  const staleClose=view.result.current.close;act(()=>view.result.current.close());click();
  act(()=>staleClose());expect(view.result.current.isOpen).toBe(true);
  act(()=>view.result.current.close());expect(view.result.current.isOpen).toBe(false);
 });
});
