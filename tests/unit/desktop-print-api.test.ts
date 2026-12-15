import { afterEach,describe,expect,it,vi } from 'vitest';
import { onRequest } from '../../functions/api/desktop-print/[action]';

const branchId='11111111-1111-4111-8111-111111111111';
const deviceId='22222222-2222-4222-8222-222222222222';
const token='Bearer a.b.c';
const url='https://premieros.pages.dev/api/desktop-print/';
const post=(action:string, body:object, bearer=token)=>onRequest({
  request:new Request(url+action,{method:'POST',headers:{Authorization:bearer,'Content-Type':'application/json'},body:JSON.stringify(body)}),params:{action},
});

describe('F2 Pages protocol boundary',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it('requires staff bearer shape and refuses malformed scope before forwarding',async()=>{
    const fetcher=vi.fn();vi.stubGlobal('fetch',fetcher);
    expect((await post('context',{branchId,deviceId},'')).status).toBe(401);
    expect((await post('claim',{branchId:'public',deviceId})).status).toBe(400);
    expect((await post('ack',{branchId,deviceId,state:'done'})).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('forwards only expected staff-scoped RPC arguments and disables caching',async()=>{
    const context={authorized:true,branchId,deviceId,printers:{kitchen:{printerName:'Xprinter XP-80',paperWidthMm:80}}};
    const fetcher=vi.fn().mockResolvedValueOnce(Response.json(context));vi.stubGlobal('fetch',fetcher);
    const result=await post('context',{branchId,deviceId,printerName:'attacker-controlled',actor:'other'});
    expect(await result.json()).toMatchObject(context);
    expect(result.headers.get('X-Print-Trace-Id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.headers.get('Cache-Control')).toBe('no-store');
    expect(fetcher).toHaveBeenCalledOnce();
    const [upstream,init]=fetcher.mock.calls[0];
    expect(upstream).toMatch(/supabase\.co\/rest\/v1\/rpc\/desktop_print_context$/);
    expect(init.headers.Authorization).toBe(token);
    expect(init.headers.apikey).toMatch(/^sb_publishable_/);
    expect(JSON.parse(init.body)).toEqual({p_branch_id:branchId,p_device_id:deviceId});
  });
  it('passes an authorization refusal without exposing backend diagnostics',async()=>{
    vi.stubGlobal('fetch',vi.fn().mockResolvedValueOnce(Response.json({message:'database data'}, {status:403})));
    const result=await post('claim',{branchId,deviceId});
    expect(result.status).toBe(403);
    expect(await result.json()).toMatchObject({error:'DESKTOP_PRINT_NOT_AUTHORIZED',traceId:expect.any(String)});
  });
});
