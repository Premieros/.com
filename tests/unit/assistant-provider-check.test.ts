// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest';
import {onRequest} from '../../functions/api/assistant/provider-check';
import {sealProviderKey} from '../../functions/_shared/assistant-provider-vault';
const origin='https://premieros.pages.dev',id='11111111-1111-4111-8111-111111111111';
const env={PREMIER_ASSISTANT_VAULT_KEY:Buffer.alloc(32,5).toString('base64'),PREMIER_ASSISTANT_RUNTIME_TOKEN:'synthetic_proof_'+'x'.repeat(43),SUPABASE_PUBLISHABLE_KEY:'synthetic-public-key'};
const key='synthetic-provider-key-only';
const freeMetadata={data:{limit:0,limit_remaining:0,is_free_tier:true,byok_usage:0,free_model_daily_requests:{remaining:40}}};
const req=(body:object,source=origin)=>new Request(origin+'/api/assistant/provider-check',{method:'POST',headers:{origin:source,authorization:'Bearer synthetic.token.value','content-type':'application/json'},body:JSON.stringify(body)});
afterEach(()=>vi.unstubAllGlobals());
it('opens encrypted key on server, probes only synthetic restricted zero-price request, then activates exact version',async()=>{
 const envelope=await sealProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id,provider:'openrouter',accountId:'test'},key);
 const f=vi.fn().mockResolvedValueOnce(Response.json({success:true,id,version:1,provider:'openrouter',model:'openrouter/free',account_id:'test',envelope}))
  .mockResolvedValueOnce(Response.json(freeMetadata))
  .mockResolvedValueOnce(Response.json({choices:[{message:{content:'OK'}}],usage:{cost:0}}))
  .mockResolvedValueOnce(Response.json({success:true,id,version:1,active:true,ciphertext:'unexpected'}));
 vi.stubGlobal('fetch',function(this:unknown,...args:Parameters<typeof fetch>){
  // Reproduce Workers' native fetch receiver check for GET and POST.
  if(this!==undefined&&this!==globalThis)throw new TypeError('Illegal invocation');
  return f(...args);
 });
 const r=await onRequest({request:req({action:'verify',id,version:1}),env});expect(await r.json()).toEqual({success:true,id,version:1,active:true});
 const start=JSON.parse(f.mock.calls[0][1].body),model=JSON.parse(f.mock.calls[2][1].body),finish=JSON.parse(f.mock.calls[3][1].body);
 expect(start.p_action).toBe('start');expect(f.mock.calls[1][0]).toBe('https://openrouter.ai/api/v1/key');expect(f.mock.calls[2][0]).toBe('https://openrouter.ai/api/v1/chat/completions');
 expect(model).toMatchObject({model:'openrouter/free',provider:{max_price:{prompt:0,completion:0,request:0,image:0},data_collection:'deny',zdr:true}});
 expect(model.messages).toEqual([{role:'system',content:'Reply with the word OK only.'},{role:'user',content:'Synthetic connection check.'}]);
 expect(finish).toMatchObject({p_action:'finish',p_args:{key_id:id,version:1,request_id:start.p_args.request_id,passed:true}});
 expect(f.mock.calls[0][1].body).not.toContain(key);expect(f.mock.calls[3][1].body).not.toContain(key);
});
it('denies staff, arbitrary messages and foreign origin before model call',async()=>{
 const f=vi.fn().mockResolvedValueOnce(Response.json({success:false,error:'NOT_ALLOWED'}));vi.stubGlobal('fetch',f);
 expect((await onRequest({request:req({action:'verify',id,version:1,prompt:'private prompt'}),env})).status).toBe(400);
 expect((await onRequest({request:req({action:'verify',id,version:1},'https://wrong.invalid'),env})).status).toBe(403);
 expect((await onRequest({request:req({action:'verify',id,version:1}),env})).status).toBe(403);
 expect(f).toHaveBeenCalledTimes(1);
});
it('never activates a paid or uncertain result and records cooldown for nonzero cost',async()=>{
 const envelope=await sealProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id,provider:'openrouter',accountId:'test'},key);
 const f=vi.fn().mockResolvedValueOnce(Response.json({success:true,id,version:1,provider:'openrouter',model:'openrouter/free',account_id:'test',envelope}))
  .mockResolvedValueOnce(Response.json(freeMetadata))
  .mockResolvedValueOnce(Response.json({choices:[{message:{content:'OK'}}],usage:{cost:0.01}}))
  .mockResolvedValueOnce(Response.json({success:true,id,version:1,active:false}));
 vi.stubGlobal('fetch',f);
 const r=await onRequest({request:req({action:'verify',id,version:1}),env});expect(r.status).toBe(409);
 expect(JSON.parse(f.mock.calls[3][1].body).p_args).toMatchObject({passed:false,cooldown_until_ms:expect.any(Number)});
});

it('does not call a model for a paid/unlimited or exhausted API key',async()=>{
 const envelope=await sealProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id,provider:'openrouter',accountId:'test'},key);
 for(const metadata of [{...freeMetadata.data,limit:null},{...freeMetadata.data,is_free_tier:false},{...freeMetadata.data,byok_usage:1},{...freeMetadata.data,free_model_daily_requests:{remaining:0}}]){
  const f=vi.fn().mockResolvedValueOnce(Response.json({success:true,id,version:1,provider:'openrouter',model:'openrouter/free',account_id:'test',envelope}))
   .mockResolvedValueOnce(Response.json({data:metadata})).mockResolvedValueOnce(Response.json({success:true,id,version:1,active:false}));
  vi.stubGlobal('fetch',f);
  expect((await onRequest({request:req({action:'verify',id,version:1}),env})).status).toBe(409);
  expect(f.mock.calls.some(c=>String(c[0]).endsWith('/chat/completions'))).toBe(false);
  expect(JSON.parse(f.mock.calls[2][1].body).p_args.passed).toBe(false);
 }
});

it('returns only a fixed diagnostic when the free key cannot be verified; no provider body or key is returned',async()=>{
 const envelope=await sealProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id,provider:'openrouter',accountId:'test'},key);
 for(const [metadata,detail] of [
   [Response.json({error:'raw private error '+key},{status:401}),'KEY_REQUEST_REJECTED'],
   [Response.json({data:{...freeMetadata.data,limit:null}}),'KEY_BUDGET_UNVERIFIED'],
   [Response.json({data:{...freeMetadata.data,is_free_tier:false}}),'KEY_FREE_TIER_UNVERIFIED'],
   [Response.json({data:{...freeMetadata.data,byok_usage:null}}),'KEY_BYOK_UNVERIFIED'],
   [Response.json({data:{...freeMetadata.data,free_model_daily_requests:undefined}}),'FREE_QUOTA_UNVERIFIED'],
   [Response.json({data:{...freeMetadata.data,free_model_daily_requests:{remaining:0}}}),'FREE_QUOTA_EXHAUSTED'],
 ] as const){
  const f=vi.fn().mockResolvedValueOnce(Response.json({success:true,id,version:1,provider:'openrouter',model:'openrouter/free',account_id:'test',envelope}))
   .mockResolvedValueOnce(metadata).mockResolvedValueOnce(Response.json({success:true,id,version:1,active:false}));
  vi.stubGlobal('fetch',f);
  const r=await onRequest({request:req({action:'verify',id,version:1}),env});expect(r.status).toBe(409);
  const body=await r.json();expect(body).toEqual({success:false,error:'FREE_ROUTE_UNAVAILABLE',detail});
  expect(JSON.stringify(body)).not.toContain(key);
  expect(f.mock.calls.every(c=>!String(c[0]).endsWith('/chat/completions'))).toBe(true);
  expect(JSON.parse(f.mock.calls[2][1].body).p_args.passed).toBe(false);
 }
});
