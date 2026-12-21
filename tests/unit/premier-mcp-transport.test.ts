import { afterEach, expect, it, vi } from 'vitest';
import { onRequest } from '../../functions/api/mcp';
const url='https://premieros.pages.dev/api/mcp';
const auth='Bearer synthetic.token.value';
const branch='11111111-1111-4111-8111-111111111111';
const op='22222222-2222-4222-8222-222222222222';
const call=(method:string,params:object={},headers:Record<string,string>={})=>onRequest({request:new Request(url,{method:'POST',headers:{authorization:auth,'content-type':'application/json',...headers},body:JSON.stringify({jsonrpc:'2.0',id:1,method,params})})});
const context={success:true,role:'cashier',tools:['list_products','create_sale']};
afterEach(()=>vi.unstubAllGlobals());
it('advertises OAuth discovery without reaching data when unauthorized',async()=>{
  const f=vi.fn();vi.stubGlobal('fetch',f);
  const r=await call('initialize',{}, {authorization:''});
  expect(r.status).toBe(401);expect(r.headers.get('WWW-Authenticate')).toContain('/.well-known/oauth-protected-resource/api/mcp');expect(f).not.toHaveBeenCalled();
});
it('rejects a foreign origin, invalid protocol version and arbitrary tool parameters',async()=>{
  const f=vi.fn().mockImplementation(async()=>Response.json(context));vi.stubGlobal('fetch',f);
  expect((await call('initialize',{}, {origin:'https://untrusted.example'})).status).toBe(403);
  expect((await call('initialize',{}, {'mcp-protocol-version':'nonexistent'})).status).toBe(400);
  expect((await (await call('tools/call',{name:'list_products',arguments:{branch_id:branch,sql:'select *'}})).json()).result.structuredContent.error).toBe('INVALID_ARGUMENTS');
  expect(f).toHaveBeenCalledTimes(1);
});
it('only discovers tools allowed by live account permissions',async()=>{
  vi.stubGlobal('fetch',vi.fn().mockImplementation(async()=>Response.json(context)));
  const r=await (await call('tools/list')).json();
  expect(r.result.tools.map((t:{name:string})=>t.name)).toEqual(['list_branches','whoami','list_products','create_sale','operation_status']);
  const rejected=await (await call('tools/call',{name:'diagnose_branch',arguments:{branch_id:branch}})).json();
  expect(rejected.result.structuredContent.error).toBe('TOOL_NOT_ALLOWED');
});
it('forwards only the exact allowlisted action and identity, not privileged credentials',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(context)).mockResolvedValueOnce(Response.json({success:true,data:[]}));
  vi.stubGlobal('fetch',f);
  const response=await call('tools/call',{name:'list_products',arguments:{branch_id:branch,search:'tea',offset:20}});
  expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toBe('no-store');
  const [target,options]=f.mock.calls[1];
  expect(target).toMatch(/\/rest\/v1\/rpc\/premier_mcp_query$/);
  expect(options.headers.Authorization).toBe(auth);
  expect(JSON.parse(options.body)).toEqual({p_tool:'list_products',p_branch_id:branch,p_args:{search:'tea',offset:20}});
});
it('preserves operation identity after a lost financial response and never retries it',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json(context)).mockRejectedValueOnce(new Error('timeout'));
  vi.stubGlobal('fetch',f);
  const r=await (await call('tools/call',{name:'create_sale',arguments:{branch_id:branch,operation_id:op,shift_id:branch,warehouse_id:branch,payment_method:'cash',expected_total:20,items:[{product_id:branch,quantity:1}]}})).json();
  expect(r.result.structuredContent).toMatchObject({error:'OUTCOME_UNCONFIRMED',operation_id:op});
  expect(f).toHaveBeenCalledTimes(2);
});
it('fails closed after revocation and on unavailable permission service',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json({success:false,error:'UNAUTHORIZED'})).mockRejectedValueOnce(new Error());
  vi.stubGlobal('fetch',f);
  expect((await call('tools/list')).status).toBe(401);
  expect((await call('tools/list')).status).toBe(503);
});
