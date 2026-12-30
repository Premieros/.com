import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PortableMobilePrintLifecycle } from '@/features/pos/components/settings/PortableMobilePrintLifecycle';

const m = vi.hoisted(() => ({
  branch: 'branch-a', can: () => true, show: vi.fn(), claim: vi.fn(), ack: vi.fn(),
  fetch: vi.fn(), scope: vi.fn(), configuredStationIds: vi.fn(), resolve: vi.fn(), print: vi.fn(),
}));
const bridge = { version: 3, configuredStationIds:m.configuredStationIds, resolve:m.resolve, print:m.print };
vi.mock('react-router-dom',()=>({useLocation:()=>({pathname:'/pos'})}));
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:{id:'actor'},session:{access_token:'synthetic-token'}})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>m.branch}));
vi.mock('@/lib/permissions',()=>({useCan:()=>m.can}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/api/rpc',()=>({rpc:vi.fn()}));
vi.mock('@/api/domains/exactPrint',()=>({exactPrint:{claim:m.claim,ack:m.ack}}));
vi.mock('@/lib/activeBranch',()=>({getActiveBranchId:()=>m.branch}));
vi.mock('@/features/pos/services/portablePrint',()=>({portableBridge:()=>bridge,portableScope:m.scope,printPortableDocument:vi.fn()}));
vi.mock('@/features/pos/services/exactPortableStations',()=>({fetchExactStations:m.fetch}));
vi.mock('@/features/pos/services/localPrintAgent',()=>({buildFixedThermalTemplateHtml:()=>'<p>test</p>'}));

const job = {id:'job-a',branchId:'branch-a',claimId:'claim-a',stationId:'station-a',template:{kind:'kitchen'}};
const tick = (ms:number) => act(async()=>{await vi.advanceTimersByTimeAsync(ms);});
beforeEach(()=>{
  vi.useFakeTimers(); vi.setSystemTime(100_000);
  m.branch='branch-a';
  m.fetch.mockReset().mockResolvedValue({enabled:true,stations:[{id:'station-a',station:'kitchen'},{id:'station-b',station:'kitchen'}]});
  m.scope.mockReset().mockImplementation(async(branchId,station,stationId)=>({branchId,station,stationId,token:'synthetic-token'}));
  m.configuredStationIds.mockReset().mockResolvedValue({success:true,stationIds:['station-a','station-b']});
  m.resolve.mockReset().mockResolvedValue({success:true,route:{name:'Synthetic'}});
  m.claim.mockReset().mockResolvedValue({data:{job:null}});
  m.ack.mockReset().mockResolvedValue({data:{success:true}});
  m.print.mockReset().mockResolvedValue({success:true,state:'accepted'});
});
afterEach(()=>{cleanup();vi.useRealTimers();});
describe('portable exact cloud queue pacing',()=>{
  it('drains next pending ticket after confirmed accepted ACK without resubmitting previous ticket',async()=>{
    m.claim.mockResolvedValueOnce({data:{job}});
    render(<PortableMobilePrintLifecycle/>);await tick(0);
    expect(m.claim).toHaveBeenCalledTimes(1);expect(m.resolve).toHaveBeenCalledTimes(2);
    expect(m.print).toHaveBeenCalledTimes(1);expect(m.ack).toHaveBeenCalledTimes(1);
    await tick(799);expect(m.claim).toHaveBeenCalledTimes(1);
    await tick(1);expect(m.claim).toHaveBeenCalledTimes(2);
    expect(m.print).toHaveBeenCalledTimes(1);expect(m.ack).toHaveBeenCalledTimes(1);
    await tick(2999);expect(m.claim).toHaveBeenCalledTimes(2);
    await tick(1);expect(m.claim).toHaveBeenCalledTimes(3);
  });
  it.each(['unknown','ack-failed'] as const)('retains idle interval after %s and never automatically resends',async mode=>{
    m.claim.mockResolvedValueOnce({data:{job}});
    if(mode==='unknown')m.print.mockResolvedValueOnce({success:false,state:'unknown'});
    else m.ack.mockResolvedValueOnce({error:{message:'synthetic error'}});
    render(<PortableMobilePrintLifecycle/>);await tick(0);
    await tick(2999);expect(m.claim).toHaveBeenCalledTimes(1);
    await tick(1);expect(m.claim).toHaveBeenCalledTimes(2);
    expect(m.print).toHaveBeenCalledTimes(1);expect(m.ack).toHaveBeenCalledTimes(1);
  });
  it('does not claim if mapped printer verification fails and stops timer on unmount',async()=>{
    m.resolve.mockResolvedValue({success:false});
    const view=render(<PortableMobilePrintLifecycle/>);await tick(0);
    expect(m.claim).not.toHaveBeenCalled();
    view.unmount();await tick(10000);expect(m.resolve).toHaveBeenCalledTimes(2);
  });
});
