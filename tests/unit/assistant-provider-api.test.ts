// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest';
import {onRequest} from '../../functions/api/assistant/providers';
import {openProviderKey} from '../../functions/_shared/assistant-provider-vault';
const origin='https://premieros.pages.dev',id='11111111-1111-4111-8111-111111111111';
const env={PREMIER_ASSISTANT_VAULT_KEY:Buffer.alloc(32,5).toString('base64'),SUPABASE_PUBLISHABLE_KEY:'synthetic-public-key'};
const key='synthetic-provider-key-only';
const args={id,version:0,provider:'openrouter',account_id:'test',label:'Test',model:'openrouter/free',priority:100,key};
const req=(action:string,a:object={},source=origin)=>new Request(origin+'/api/assistant/providers',{method:'POST',headers:{origin:source,authorization:'Bearer synthetic.token.value','content-type':'application/json'},body:JSON.stringify({action,args:a})});
afterEach(()=>vi.unstubAllGlobals());
it('encrypts before forwarding to the exact authorized RPC; response never contains secret',async()=>{
  const f=vi.fn().mockResolvedValue(Response.json({success:true,id,version:1,ciphertext:'unexpected'}));vi.stubGlobal('fetch',f);
  const r=await onRequest({request:req('save',args),env});expect(r.status).toBe(200);expect(r.headers.get('cache-control')).toBe('no-store');
  const result=await r.json();expect(result).toEqual({success:true,id,version:1});
  const [url,options]=f.mock.calls[0];expect(url).toMatch(/\/rpc\/premier_assistant_provider_manage$/);expect(options.redirect).toBe('error');expect(options.headers.authorization).toBe('Bearer synthetic.token.value');
  expect(options.body).not.toContain(key);
  const sent=JSON.parse(options.body).p_args;
  expect(await openProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id,provider:'openrouter',accountId:'test'},sent.envelope)).toBe(key);
});
it('rejects paid models, arbitrary fields, foreign origin and missing vault before upstream access',async()=>{
  const f=vi.fn();vi.stubGlobal('fetch',f);
  expect((await onRequest({request:req('save',{...args,model:'paid/model'}),env})).status).toBe(400);
  expect((await onRequest({request:req('save',{...args,url:'https://example.invalid'}),env})).status).toBe(400);
  expect((await onRequest({request:req('list',{},'https://example.invalid'),env})).status).toBe(403);
  expect((await onRequest({request:req('list'),env:{}})).status).toBe(503);
  expect(f).not.toHaveBeenCalled();
});
it('projects only metadata, fails closed on database permission denial',async()=>{
  const f=vi.fn().mockResolvedValueOnce(Response.json({success:true,rows:[{id,provider:'openrouter',label:'Test',model:'openrouter/free',version:1,envelope:{ciphertext:key}}]})).mockResolvedValueOnce(Response.json({success:false,error:'NOT_ALLOWED'}));vi.stubGlobal('fetch',f);
  const text=await (await onRequest({request:req('list'),env})).text();expect(text).not.toContain(key);expect(text).not.toContain('envelope');expect(text).toContain('awaiting_verification');
  expect((await onRequest({request:req('save',args),env})).status).toBe(403);
});

it('accepts only the exact NVIDIA prototype models and seals them without reaching NVIDIA',async()=>{
 const key='nvapi-synthetic-prototype-key-only';
 const fixture={...args,provider:'nvidia',model:'nvidia/nemotron-3.5-decision-8b',key};
 const f=vi.fn().mockResolvedValue(Response.json({success:true,id,version:1}));vi.stubGlobal('fetch',f);
 expect((await onRequest({request:req('save',{...fixture,model:'nvidia/unknown'}),env})).status).toBe(400);
 expect((await onRequest({request:req('save',{...fixture,key:'wrong-kind-of-key'}),env})).status).toBe(400);
 expect(f).not.toHaveBeenCalled();
 expect((await onRequest({request:req('save',fixture),env})).status).toBe(200);
 expect(f).toHaveBeenCalledTimes(1);
 const [url,options]=f.mock.calls[0];expect(url).toMatch(/\/rpc\/premier_assistant_provider_manage$/);
 expect(options.body).not.toContain(key);
 const sent=JSON.parse(options.body).p_args;
 expect(await openProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id,provider:'nvidia',accountId:'test'},sent.envelope)).toBe(key);
});

it('updates only an existing free model revision without reading or returning the key',async()=>{
  const a={id,version:3,model:'z-ai/glm-5.3:free'};
  const f=vi.fn().mockResolvedValue(Response.json({success:true,id,version:4,active:false,envelope:{ciphertext:'synthetic-do-not-return'}}));vi.stubGlobal('fetch',f);
  const r=await onRequest({request:req('set_model',a),env:{...env,PREMIER_ASSISTANT_VAULT_KEY:'not-a-real-master-key'}});
  expect(r.status).toBe(200);expect(await r.json()).toEqual({success:true,id,version:4,active:false});
  expect(f).toHaveBeenCalledTimes(1);expect(f.mock.calls[0][0]).toMatch(/\/rpc\/premier_assistant_provider_manage$/);
  expect(JSON.parse(f.mock.calls[0][1].body)).toEqual({p_action:'set_model',p_args:a});
});
it('fails closed for invalid model edits, stale revision, permission denial and unconfirmed mutation result',async()=>{
  const a={id,version:3,model:'z-ai/glm-5.3:free'};
  const f=vi.fn();vi.stubGlobal('fetch',f);
  for(const invalid of [{...a,version:0},{...a,version:999999999},{...a,model:'paid/model'},{...a,model:'vendor/model:free;bad'},{...a,key:'synthetic'},{...a,envelope:{}},{...a,provider:'gemini'}])
    expect((await onRequest({request:req('set_model',invalid),env})).status).toBe(400);
  expect((await onRequest({request:req('set_model',a,'https://example.invalid'),env})).status).toBe(403);
  expect(f).not.toHaveBeenCalled();
  f.mockResolvedValueOnce(Response.json({success:false,error:'NOT_ALLOWED'}));expect((await onRequest({request:req('set_model',a),env})).status).toBe(403);
  f.mockResolvedValueOnce(Response.json({success:false,error:'STALE_PROVIDER'}));expect((await onRequest({request:req('set_model',a),env})).status).toBe(409);
  for(const invalid of [{id,version:3,active:false},{id,version:4,active:true},{id,version:4}]) {
    f.mockResolvedValueOnce(Response.json({success:true,...invalid}));
    expect((await onRequest({request:req('set_model',a),env})).status).toBe(503);
  }
});
