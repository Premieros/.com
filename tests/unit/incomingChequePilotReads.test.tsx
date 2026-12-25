import {renderHook,act} from '@testing-library/react';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {pilotFinanceConfig,useIncomingChequePilotReads} from '@/features/accounting/services/useIncomingChequePilotReads';

const x=vi.hoisted(()=>{
  const actor='10000000-0000-4000-8000-000000000001', pilot='10000000-0000-4000-8000-000000000002',
    other='10000000-0000-4000-8000-000000000003',foreign='10000000-0000-4000-8000-000000000004';
  return {actor,pilot,other,foreign,selected:[pilot,other],permitted:true,loading:false};
});
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:x.actor},session:{user:{id:x.actor},
  access_token:'test.'+btoa(JSON.stringify({sub:x.actor,role:'authenticated'})).replace(/=+$/,'')+'.signature'},loading:x.loading})}));
vi.mock('@/lib/branchScope',()=>({useBranchScope:()=>({selectedBranchIds:x.selected,loading:x.loading})}));
vi.mock('@/lib/permissions',()=>({useCan:()=>()=>x.permitted}));
vi.mock('@/lib/supabase',()=>({nativeSupabaseConnection:Object.freeze({projectUrl:'https://native-fixture.invalid',publishableKey:'sb_publishable_fixture'})}));
const sale='10000000-0000-4000-8000-000000000005';
const party='10000000-0000-4000-8000-000000000006';
const config={branchId:x.pilot,enableSetup:true};
const reply=()=>new Response(JSON.stringify({verified:true}),{status:200});
afterEach(()=>{vi.unstubAllGlobals();x.selected=[x.pilot,x.other];x.permitted=true;x.loading=false;});
describe('explicit route pilot read binding',()=>{
  it('pins finance config to the same native identity, ignoring caller credentials',()=>{
    expect(pilotFinanceConfig({...config,...{projectUrl:'https://foreign.invalid',publishableKey:'wrong'}})).toEqual({
      branchId:x.pilot,enableSetup:true,projectUrl:'https://native-fixture.invalid',publishableKey:'sb_publishable_fixture'
    });
  });
  it('reads canonical sales positions for both selected branches, denies foreign branch before fetch',async()=>{
    const fetch=vi.fn(async()=>reply());vi.stubGlobal('fetch',fetch);
    const {result}=renderHook(()=>useIncomingChequePilotReads(config,'sales'));
    await result.current.salePositions!(x.pilot,[sale]);await result.current.salePositions!(x.other,[sale]);
    await expect(result.current.salePositions!(x.foreign,[sale])).rejects.toThrow('SCOPE_CHANGED');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls).toHaveLength(2);
    const actual=fetch.mock.calls as unknown as [string,RequestInit][];
    expect(actual.map(([url])=>url)).toEqual(Array(2).fill('https://native-fixture.invalid/rest/v1/rpc/finance_incoming_cheque_sale_positions'));
    expect(actual.map(([,opts])=>JSON.parse(String(opts.body)).p_branch)).toEqual([x.pilot,x.other]);
  });
  it('blocks delayed response across branch switch away and back, even when old scope returns',async()=>{
    let finish!:(r:Response)=>void;
    const fetch=vi.fn(()=>new Promise<Response>(resolve=>{finish=resolve}));vi.stubGlobal('fetch',fetch);
    const {result,rerender}=renderHook(()=>useIncomingChequePilotReads(config,'sales'));
    const old=result.current.salePositions!;const pending=old(x.pilot,[sale]);
    const rejection=expect(pending).rejects.toThrow('SCOPE_CHANGED');
    await act(async()=>{x.selected=[x.other];rerender()});
    await act(async()=>{x.selected=[x.pilot,x.other];rerender()});
    finish(reply());await rejection;
    await expect(old(x.pilot,[sale])).rejects.toThrow('SCOPE_CHANGED');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
  it('keeps payment selector fail-closed on permission loss instead of falling back to raw native data',async()=>{
    const fetch=vi.fn(async()=>reply());vi.stubGlobal('fetch',fetch);
    const {result,rerender}=renderHook(()=>useIncomingChequePilotReads(config,'payments'));
    const old=result.current.collectibleInvoices!;
    await old(x.pilot,party,null);
    await act(async()=>{x.permitted=false;rerender()});
    await expect(result.current.collectibleInvoices!(x.pilot,party,null)).rejects.toThrow('SCOPE_CHANGED');
    await expect(old(x.pilot,party,null)).rejects.toThrow('SCOPE_CHANGED');
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
