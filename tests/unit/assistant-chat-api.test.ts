// @vitest-environment node
import {afterEach,expect,it,vi} from 'vitest';
import {onRequest} from '../../functions/api/assistant/chat';
import {sealProviderKey} from '../../functions/_shared/assistant-provider-vault';
const origin='https://premieros.pages.dev',branch='11111111-1111-4111-8111-111111111111',actor='22222222-2222-4222-8222-222222222222',keyId='33333333-3333-4333-8333-333333333333';
const env={SUPABASE_PUBLISHABLE_KEY:'synthetic-public',PREMIER_ASSISTANT_VAULT_KEY:Buffer.alloc(32,9).toString('base64'),PREMIER_ASSISTANT_RUNTIME_TOKEN:'synthetic_'+ 'x'.repeat(43)};
const jwt='x.'+Buffer.from(JSON.stringify({sub:actor})).toString('base64url')+'.x';
const req=(action:string,args:object={})=>new Request(origin+'/api/assistant/chat',{method:'POST',headers:{origin,'content-type':'application/json',authorization:'Bearer '+jwt},body:JSON.stringify({action,branch_id:branch,...args})});
const envelope=()=>sealProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id:keyId,provider:'openrouter',accountId:'synthetic'},'synthetic-api-key');
afterEach(()=>vi.unstubAllGlobals());
async function fixtures(model:object,tools=[{tool:'open_shift',write:true},{tool:'list_products',write:false}]){
  const sealed=await envelope();const f=vi.fn().mockImplementation(async(url:string,options:RequestInit)=>{
    if(url==='https://openrouter.ai/api/v1/key')return Response.json({data:{limit:0,limit_remaining:0,is_free_tier:true,byok_usage:0,free_model_daily_requests:{remaining:40}}});
    const data=JSON.parse(String(options.body));
    if(url.endsWith('premier_web_assistant_call')){
      if(data.p_tool==='branch_capabilities')return Response.json({success:true,branch_id:branch,tools});
      return Response.json({success:true,shift_id:'synthetic-shift'});
    }
    if(url.endsWith('premier_web_assistant_query'))return Response.json({success:true,data:[{name:'Synthetic product'}]});
    if(url.endsWith('premier_assistant_provider_runtime')){
      if(data.p_action==='routes')return Response.json({success:true,branch_id:branch,routes:[{id:keyId,provider:'openrouter',account_id:'synthetic',model:'openrouter/free',priority:1,enabled:true}]});
      if(data.p_action==='claim')return Response.json({success:true,branch_id:branch,key_id:keyId,provider:'openrouter',account_id:'synthetic',model:'openrouter/free',envelope:sealed});
    }
    if(url==='https://openrouter.ai/api/v1/chat/completions')return Response.json({choices:[{message:{content:JSON.stringify(model)}}],usage:{cost:0}});
    throw Error('unexpected request');
  });vi.stubGlobal('fetch',function(this:unknown,...args:Parameters<typeof fetch>){
    // Cloudflare Workers rejects a native fetch invoked with a foreign receiver.
    if(this!==undefined&&this!==globalThis)throw new TypeError('Illegal invocation');
    return f(...args);
  });return f;
}
it('requires user consent and branch checks before model request',async()=>{
  const f=await fixtures({kind:'answer',text:'Public information'});
  const r=await onRequest({request:req('ask',{message:'help'}),env});expect(r.status).toBe(400);
  expect(f.mock.calls.every(x=>!String(x[0]).includes('openrouter.ai'))).toBe(true);
});
it('model proposes exact write but does not execute until signed proposal confirmed; stable ID retained',async()=>{
  const f=await fixtures({kind:'action',tool:'open_shift',args:{notes:'Test'}});
  const r=await onRequest({request:req('ask',{message:'Open shift',external_consent:true}),env});const p=await r.json();
  expect(p).toMatchObject({success:true,kind:'proposal',tool:'open_shift',args:{notes:'Test'}});
  expect(f.mock.calls.filter(x=>String(x[0]).endsWith('premier_web_assistant_call')).length).toBe(1);
  const modelReq=f.mock.calls.find(x=>String(x[0]).endsWith('/api/v1/chat/completions'))!;expect(JSON.parse(String(modelReq[1].body))).toMatchObject({provider:{zdr:true,data_collection:'deny',max_price:{prompt:0,completion:0}}});
  const bad=await onRequest({request:req('confirm',{proposal:p.proposal+'x'}),env});expect(bad.status).toBe(403);
  const executed=await onRequest({request:req('confirm',{proposal:p.proposal}),env});expect(await executed.json()).toMatchObject({kind:'outcome',success:true,operation_id:p.operation_id});
  const call=f.mock.calls.find(x=>x[1].body&&JSON.parse(x[1].body).p_tool==='open_shift');expect(JSON.parse(call![1].body)).toMatchObject({p_branch_id:branch,p_operation_id:p.operation_id,p_args:{notes:'Test'}});
});
it('rejects an unauthorized or cross-branch proposal; authorized read returns database data without sending it back to model',async()=>{
  let f=await fixtures({kind:'action',tool:'create_sale',args:{}});
  expect((await onRequest({request:req('ask',{message:'Sell',external_consent:true}),env})).status).toBe(422);
  f=await fixtures({kind:'action',tool:'list_products',args:{branch_id:actor}});
  expect((await onRequest({request:req('ask',{message:'Find products',external_consent:true}),env})).status).toBe(422);
  f=await fixtures({kind:'action',tool:'list_products',args:{}});
  const r=await onRequest({request:req('ask',{message:'Find products',external_consent:true}),env});
  expect(await r.json()).toMatchObject({kind:'read',success:true,result:{data:[{name:'Synthetic product'}]}});
  expect(f.mock.calls.filter(x=>String(x[0]).endsWith('/api/v1/chat/completions'))).toHaveLength(1);
});


it('stops all model requests after nonzero cost even when runtime cooldown storage fails',async()=>{
 const id2='44444444-4444-4444-8444-444444444444';
 const keys=[{id:keyId,account_id:'synthetic',envelope:await envelope()},{id:id2,account_id:'synthetic-second',envelope:await sealProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id:id2,provider:'openrouter',accountId:'synthetic-second'},'synthetic-second-key')}];
 let modelCalls=0;
 const f=vi.fn().mockImplementation(async(url:string,options:RequestInit)=>{
  if(url.endsWith('/api/v1/key'))return Response.json({data:{limit:0,limit_remaining:0,is_free_tier:true,byok_usage:0,free_model_daily_requests:{remaining:40}}});
  const data=JSON.parse(String(options.body));
  if(url.endsWith('premier_web_assistant_call'))return Response.json({success:true,branch_id:branch,tools:[]});
  if(url.endsWith('premier_assistant_provider_runtime')){
   if(data.p_action==='routes')return Response.json({success:true,branch_id:branch,routes:keys.map((k,i)=>({id:k.id,provider:'openrouter',account_id:k.account_id,model:'openrouter/free',priority:i+1,enabled:true}))});
   if(data.p_action==='claim'){const k=keys.find(x=>x.id===data.p_args.key_id)!;return Response.json({success:true,branch_id:branch,key_id:k.id,provider:'openrouter',account_id:k.account_id,model:'openrouter/free',envelope:k.envelope});}
   if(data.p_action==='cooldown')throw Error('synthetic cooldown storage failure');
  }
  if(url.endsWith('/api/v1/chat/completions'))return Response.json({choices:[{message:{content:JSON.stringify({kind:'answer',text:'Synthetic answer'})}}],usage:{cost:++modelCalls===1?0.01:0}});
  throw Error('Unexpected synthetic request');
 });vi.stubGlobal('fetch',f);
 const r=await onRequest({request:req('ask',{message:'Synthetic help',external_consent:true}),env});
 expect(r.status).toBe(503);expect(await r.json()).toMatchObject({success:false,error:'SERVICE_UNAVAILABLE'});
 expect(modelCalls).toBe(1);expect(f.mock.calls.filter(c=>String(c[0]).endsWith('/api/v1/key'))).toHaveLength(1);
 expect(f.mock.calls.filter(c=>String(c[0]).endsWith('premier_assistant_provider_runtime')&&JSON.parse(String(c[1].body)).p_action==='claim')).toHaveLength(1);
 expect(f.mock.calls.filter(c=>String(c[0]).endsWith('premier_assistant_provider_runtime')&&JSON.parse(String(c[1].body)).p_action==='cooldown')).toHaveLength(1);
});
