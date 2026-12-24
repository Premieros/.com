import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createScopedChequeRpc } from '@/features/accounting/services/incomingChequeRpc';
import type { ChequeScope } from '@/features/accounting/services/incomingChequeAttempt';

const actorId='10000000-0000-4000-8000-000000000001';
const branchId='10000000-0000-4000-8000-000000000002';
const foreign='10000000-0000-4000-8000-000000000003';
const instrument='10000000-0000-4000-8000-000000000004';
const sale='10000000-0000-4000-8000-000000000005';
const scope={actorId,branchId};
const projectUrl='https://synthetic.invalid';
const publishableKey='sb_publishable_synthetic';
const jwt=(sub:string,role='authenticated')=>'synthetic.'+btoa(JSON.stringify({sub,role})).replace(/=+$/,'')+'.signature';
const accessToken=jwt(actorId);
const reply=(value:unknown)=>new Response(JSON.stringify(value),{status:200});
function fixture(){
  let current:ChequeScope|null=scope;
  const session=vi.fn(async()=>({...scope,accessToken}));
  const fetch=vi.fn<typeof globalThis.fetch>().mockResolvedValue(reply({ok:true}));
  const ports={projectUrl,publishableKey,fetch,currentScope:()=>current,authenticatedSession:session};
  return {ports,fetch,session,setScope:(s:ChequeScope|null)=>{current=s}};
}
describe('scoped incoming cheque RPC candidate',()=>{
  beforeEach(()=>vi.useRealTimers());
  afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals()});
  it('maps only declared exact native read RPC parameters and one bearer per call',async()=>{
    const f=fixture(), api=createScopedChequeRpc(scope,f.ports);
    const cursor={due_on:'2026-12-01',id:instrument};
    const invoiceCursor={created_at:'2026-12-01T00:00:00.123456Z',id:sale};
    const cases=[
      [()=>api.pilotState(branchId),'finance_incoming_cheque_pilot_state',{p_branch:branchId}],
      [()=>api.load(branchId,cursor),'finance_incoming_cheque_list',{p_branch:branchId,p_after_due:cursor.due_on,p_after_id:instrument}],
      [()=>api.receipt.customers(branchId,null),'finance_incoming_cheque_customers',{p_branch:branchId,p_after_id:null}],
      [()=>api.receipt.invoices(branchId,instrument,invoiceCursor),'finance_incoming_cheque_collectible_invoices',{p_branch:branchId,p_party:instrument,p_after_created_at:invoiceCursor.created_at,p_after_id:sale}],
      [()=>api.lifecycle(branchId,instrument,'clear',null),'finance_incoming_cheque_lifecycle_choices',{p_branch:branchId,p_instrument:instrument,p_action:'clear',p_after_id:null}],
      [()=>api.salePositions(branchId,[sale]),'finance_incoming_cheque_sale_positions',{p_branch:branchId,p_sales:[sale]}],
    ] as const;
    for(const [call,name,body] of cases){
      f.fetch.mockResolvedValueOnce(reply({ok:true}));
      await expect(call()).resolves.toEqual({ok:true});
      const [url,config]=f.fetch.mock.lastCall!;
      expect(url).toBe(projectUrl+'/rest/v1/rpc/'+name);
      expect(config).toMatchObject({method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
        headers:{Authorization:'Bearer '+accessToken,apikey:publishableKey}});
      expect(JSON.parse(config!.body as string)).toEqual(body);
    }
    expect(f.fetch).toHaveBeenCalledTimes(6);
  });
  it('rejects branch mismatch, stale authentication and invalid batch before network',async()=>{
    const f=fixture(), api=createScopedChequeRpc(scope,f.ports);
    await expect(api.load(foreign,null)).rejects.toThrow('SCOPE_CHANGED');
    await expect(api.pilotState(foreign)).rejects.toThrow('SCOPE_CHANGED');
    await expect(api.salePositions(branchId,[sale,sale])).rejects.toThrow('INVALID_SALE_POSITIONS');
    f.session.mockResolvedValueOnce({actorId:foreign,branchId,accessToken});
    await expect(api.load(branchId,null)).rejects.toThrow('SESSION_CHANGED');
    f.session.mockResolvedValueOnce({...scope,accessToken:jwt(foreign)});
    await expect(api.load(branchId,null)).rejects.toThrow('SESSION_CHANGED');
    f.setScope(null);
    await expect(api.load(branchId,null)).rejects.toThrow('SCOPE_CHANGED');
    expect(f.fetch).not.toHaveBeenCalled();
  });
  it('does not deliver stale responses after branch switch or retry HTTP errors',async()=>{
    const f=fixture(), api=createScopedChequeRpc(scope,f.ports);
    f.fetch.mockImplementationOnce(async()=>{f.setScope({...scope,branchId:foreign});return reply({ok:true})});
    await expect(api.load(branchId,null)).rejects.toThrow('SCOPE_CHANGED');
    f.setScope(scope);
    f.fetch.mockResolvedValueOnce(new Response('private server detail',{status:503}));
    await expect(api.load(branchId,null)).rejects.toThrow('CHEQUE_RPC_UNCONFIRMED');
    expect(f.fetch).toHaveBeenCalledTimes(2);
  });
  it('times out lookup without sending a delayed request',async()=>{
    vi.useFakeTimers();
    const f=fixture(), api=createScopedChequeRpc(scope,f.ports,50);
    let resolve!:(s:{actorId:string;branchId:string;accessToken:string})=>void;
    f.session.mockImplementationOnce(()=>new Promise(r=>{resolve=r}));
    const pending=api.load(branchId,null);
    const rejected=expect(pending).rejects.toThrow('CHEQUE_REQUEST_TIMEOUT');
    await vi.advanceTimersByTimeAsync(51);
    await rejected;
    resolve({...scope,accessToken});
    await Promise.resolve();
    expect(f.fetch).not.toHaveBeenCalled();
  });
  it('submits once, resolves the same operation after a lost response, and checks exact native journal evidence',async()=>{
    const f=fixture(), operation='10000000-0000-4000-8000-000000000006', journal='10000000-0000-4000-8000-000000000007';
    const data=new Map<string,string>();
    vi.stubGlobal('window',{isSecureContext:true,localStorage:{getItem:(k:string)=>data.get(k)??null,
      setItem:(k:string,v:string)=>data.set(k,v),removeItem:(k:string)=>data.delete(k)},crypto:{randomUUID:()=>operation}});
    vi.stubGlobal('navigator',{locks:{request:(_name:string,_opts:unknown,cb:()=>Promise<unknown>)=>cb()}});
    const api=createScopedChequeRpc(scope,f.ports);
    const client=api.recovery(scope);
    const base={p_operation:operation,p_actor:actorId,p_branch:branchId,p_instrument:instrument,p_action:'receive'};
    const payload={number:'000001',amount:'10.00'};
    f.fetch.mockRejectedValueOnce(new Error('lost response'));
    await expect(client.submit(instrument,'receive',payload)).rejects.toThrow('lost response');
    expect(client.pending()?.attempt.operationId).toBe(operation);
    expect(JSON.parse(f.fetch.mock.lastCall![1]!.body as string)).toEqual({...base,p_mode:'submit',p_payload:payload});
    const otherProject=createScopedChequeRpc(scope,{...f.ports,projectUrl:'https://other-synthetic.invalid'}).recovery(scope);
    expect(otherProject.pending()).toBeNull();
    const reopened=api.recovery(scope);
    await expect(reopened.submit(instrument,'receive',payload)).rejects.toThrow('RESOLVE_OR_REVIEW_EXISTING_ATTEMPT');
    const evidence={operation_id:operation,actor_id:actorId,branch_id:branchId,instrument_id:instrument,action:'receive',state:'pending',journal_id:journal};
    f.fetch.mockResolvedValueOnce(reply({...evidence,status:'posted'}));
    await reopened.resolve();
    expect(JSON.parse(f.fetch.mock.lastCall![1]!.body as string)).toEqual({...base,p_mode:'resolve',p_payload:null});
    f.fetch.mockResolvedValueOnce(reply({...evidence,posted:true}));
    await reopened.acknowledge(operation);
    expect(f.fetch.mock.lastCall![0]).toBe(projectUrl+'/rest/v1/rpc/finance_incoming_cheque_journal_evidence');
    expect(JSON.parse(f.fetch.mock.lastCall![1]!.body as string)).toEqual({...base,p_journal:journal});
    expect(reopened.pending()).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(3);
  });
  it('requires a secure exact origin and expected recovery scope',()=>{
    const f=fixture();
    expect(()=>createScopedChequeRpc(scope,{...f.ports,projectUrl:'http://synthetic.invalid'})).toThrow('INVALID_CHEQUE_API_CONFIG');
    expect(()=>createScopedChequeRpc(scope,{...f.ports,projectUrl:'https://synthetic.invalid/extra'})).toThrow('INVALID_CHEQUE_API_CONFIG');
    expect(()=>createScopedChequeRpc(scope,{...f.ports,publishableKey:jwt(actorId,'service_role')})).toThrow('INVALID_CHEQUE_API_CONFIG');
    expect(()=>createScopedChequeRpc(scope,f.ports).recovery({...scope,branchId:foreign})).toThrow('SCOPE_CHANGED');
  });
});
