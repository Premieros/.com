// @vitest-environment jsdom
import { afterEach,beforeEach,describe,expect,it,vi } from 'vitest';
import { act,cleanup,render } from '@testing-library/react';
const m=vi.hoisted(()=>({
  branch:'branch-a', bridgeEnabled:true, allowed:true, rpc:vi.fn(), claim:vi.fn(),ack:vi.fn(),
  fetch:vi.fn(),configured:vi.fn(),resolve:vi.fn(),print:vi.fn(),dispatch:vi.fn(),show:vi.fn(),
}));
const actor={id:'staff'},session={access_token:'synthetic'},loc={pathname:'/pos'};
const can=()=>m.allowed;
const bridge={version:3,configuredStationIds:m.configured,resolve:m.resolve,print:m.print};
vi.mock('@/context/AuthContext',()=>({useAuth:()=>({user:actor,session})}));
vi.mock('@/lib/useBranchFilter',()=>({useBranchFilter:()=>m.branch}));
vi.mock('@/lib/activeBranch',()=>({getActiveBranchId:()=>m.branch}));
vi.mock('@/lib/permissions',()=>({useCan:()=>can}));
vi.mock('react-router-dom',()=>({useLocation:()=>loc}));
vi.mock('@/components/Toast',()=>({useToast:()=>({show:m.show})}));
vi.mock('@/api/rpc',()=>({rpc:m.rpc}));
vi.mock('@/api/domains/exactPrint',()=>({exactPrint:{claim:m.claim,ack:m.ack}}));
vi.mock('@/features/pos/services/exactPortableStations',()=>({fetchExactStations:m.fetch}));
vi.mock('@/features/pos/services/portablePrint',()=>({
  portableBridge:()=>m.bridgeEnabled?bridge:undefined,
  portableScope:async(branchId:string,station:string,stationId?:string)=>({branchId,station,stationId,token:'synthetic'}),
  printPortableDocument:vi.fn(),
}));
vi.mock('@/features/pos/services/localPrintAgent',()=>({buildFixedThermalTemplateHtml:()=>'<html>test</html>'}));
vi.mock('@/features/pos/services/kitchenDispatch',()=>({dispatchKitchenStations:m.dispatch}));
import { PortableMobilePrintLifecycle } from '@/features/pos/components/settings/PortableMobilePrintLifecycle';
import { sendOrderToKitchen } from '@/features/pos/services/kitchen';
const queued={success:true,sent:[{quantity:1,order_item_id:'line'}],branch_print_handled:true,
  branch_print_stations:[{station_code:'prep',item_count:1,state:'queued'}]};
const empty={data:{success:true,job:null},error:null};
const job={id:'job1',branchId:'branch-a',stationId:'station1',claimId:'claim1',template:{kind:'kitchen'}};
const request={p_order_id:'order1',p_branch_id:'branch-a'};
const wake=(branchId='branch-a')=>window.dispatchEvent(new CustomEvent('premier-exact-print-local-queued',{detail:{branchId}}));
async function tick(ms:number){await act(async()=>{await vi.advanceTimersByTimeAsync(ms);});}
async function flush(){await act(async()=>{for(let i=0;i<20;i++)await Promise.resolve();});}

beforeEach(()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));vi.resetAllMocks();
  m.branch='branch-a';m.bridgeEnabled=true;m.allowed=true;
  m.fetch.mockResolvedValue({version:1,enabled:true,stations:[{id:'station1',station:'kitchen'}]});
  m.configured.mockResolvedValue({success:true,stationIds:['station1']});
  m.resolve.mockResolvedValue({success:true,route:{name:'XP-80',width:80}});
  m.claim.mockResolvedValue(empty);m.ack.mockResolvedValue({data:{success:true},error:null});
  m.print.mockResolvedValue({success:true,state:'accepted'});m.rpc.mockResolvedValue({data:queued,error:null});
});
afterEach(()=>{cleanup();vi.useRealTimers();});
describe('direct Windows same-renderer queue wake',()=>{
  it('keeps ordinary 3s polling and prints a confirmed Windows send immediately once',async()=>{
    render(<PortableMobilePrintLifecycle/>);await flush();
    expect(m.claim).toHaveBeenCalledTimes(1);
    await tick(1000);expect(m.claim).toHaveBeenCalledTimes(1);
    m.claim.mockResolvedValueOnce({data:{success:true,job},error:null});
    expect(await sendOrderToKitchen(request)).toMatchObject({success:true});
    expect(m.rpc).toHaveBeenCalledExactlyOnceWith('send_to_kitchen_portable',{p_order_id:'order1',p_branch_id:'branch-a',p_sent_by:null});
    expect(m.dispatch).not.toHaveBeenCalled();await tick(0);
    expect(m.claim).toHaveBeenCalledTimes(2);
    expect(m.claim).toHaveBeenLastCalledWith({p_branch_id:'branch-a',p_station_ids:['station1']});
    expect(m.print).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({branchId:'branch-a',stationId:'station1',printerName:'XP-80',ticketId:'exact-mobile:job1',nativeProgressUi:false}));
    expect(m.ack).toHaveBeenCalledExactlyOnceWith({p_branch_id:'branch-a',p_job_id:'job1',p_claim_id:'claim1',p_outcome:'accepted'});
    await tick(2999);expect(m.claim).toHaveBeenCalledTimes(2);await tick(1);expect(m.claim).toHaveBeenCalledTimes(3);
  });
  it('coalesces concurrent wakes while claim is in flight',async()=>{
    let finish!:(v:typeof empty)=>void;
    m.claim.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    render(<PortableMobilePrintLifecycle/>);await flush();expect(m.claim).toHaveBeenCalledTimes(1);
    wake();wake();await tick(0);expect(m.claim).toHaveBeenCalledTimes(1);
    finish(empty);await flush();await tick(0);expect(m.claim).toHaveBeenCalledTimes(2);
    await tick(2999);expect(m.claim).toHaveBeenCalledTimes(2);
  });
  it.each(['unknown','failed','ack-error'])('does not expedite after %s outcome',async scenario=>{
    let finish!:(v:{success:boolean;state:string})=>void;
    m.claim.mockResolvedValueOnce({data:{success:true,job},error:null});
    m.print.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    if(scenario==='ack-error')m.ack.mockResolvedValueOnce({data:null,error:{message:'lost'}});
    render(<PortableMobilePrintLifecycle/>);await flush();wake();wake();
    finish({success:scenario==='ack-error',state:scenario==='ack-error'?'accepted':scenario});await flush();await tick(0);
    expect(m.claim).toHaveBeenCalledTimes(1);expect(m.print).toHaveBeenCalledTimes(1);expect(m.ack).toHaveBeenCalledTimes(1);
    await tick(2999);expect(m.claim).toHaveBeenCalledTimes(1);await tick(1);expect(m.claim).toHaveBeenCalledTimes(2);
  });
  it('ignores another branch, refuses missing local printer and cleans up on unmount',async()=>{
    const a=render(<PortableMobilePrintLifecycle/>);await flush();wake('other');await tick(0);expect(m.claim).toHaveBeenCalledTimes(1);
    m.resolve.mockResolvedValue({success:false});wake();await tick(0);expect(m.claim).toHaveBeenCalledTimes(1);
    a.unmount();wake();await tick(6000);expect(m.claim).toHaveBeenCalledTimes(1);
  });
  it('does not wake for phone, suppressed, empty, failed, or switched branch sends',async()=>{
    const cb=vi.fn();window.addEventListener('premier-exact-print-local-queued',cb);
    try{
      m.bridgeEnabled=false;await sendOrderToKitchen(request);m.bridgeEnabled=true;
      m.rpc.mockResolvedValueOnce({data:{...queued,branch_print_stations:[]},error:null});await sendOrderToKitchen(request);
      m.rpc.mockResolvedValueOnce({data:{...queued,sent:[]},error:null});await sendOrderToKitchen(request);
      m.rpc.mockResolvedValueOnce({data:null,error:{message:'lost'}});await sendOrderToKitchen(request);
      let finish!:(v:{data:typeof queued;error:null})=>void;
      m.rpc.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
      const p=sendOrderToKitchen(request);m.branch='branch-b';finish({data:queued,error:null});await p;
      expect(cb).not.toHaveBeenCalled();
    }finally{window.removeEventListener('premier-exact-print-local-queued',cb);}
  });
});
