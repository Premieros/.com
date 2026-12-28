// @vitest-environment node
import {expect,it,vi} from 'vitest';
import {routeFreeText,providerRegistry,type ProviderRoute,type FreeAccountEvidence} from '../../functions/_shared/assistant-free-router';
import {openProviderKey,sealProviderKey} from '../../functions/_shared/assistant-provider-vault';
const route=(id:string,provider:ProviderRoute['provider'],model:string,accountId=id,priority=1):ProviderRoute=>({id,provider,accountId,model,priority,enabled:true});
const input={system:'Public help only',prompt:'How do I open a shift?',classification:'public' as const};
const deps=()=>({fetch:vi.fn<typeof fetch>(),getKey:vi.fn(async()=> 'synthetic-key-123'),cooldownUntil:vi.fn(async()=>0),setCooldown:vi.fn(async()=>{}),now:()=>1000000});
const answer=()=>Response.json({choices:[{message:{content:'Public answer'}}],usage:{cost:0}});
it('routes only explicitly free OpenRouter models with hard zero price and no caller endpoints',async()=>{
  const d=deps();d.fetch.mockResolvedValue(answer());
  const r=await routeFreeText(input,[route('paid','openrouter','openai/gpt-5'),route('free','openrouter','openrouter/free')],d);
  expect(r).toMatchObject({ok:true,routeId:'free'});
  expect(d.fetch).toHaveBeenCalledTimes(1);
  const [url,init]=d.fetch.mock.calls[0];expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');expect(init?.redirect).toBe('manual');
  expect(JSON.parse(String(init?.body))).toMatchObject({model:'openrouter/free',provider:{max_price:{prompt:0,completion:0,request:0,image:0},data_collection:'deny'},stream:false});
  expect(JSON.parse(String(init?.body))).not.toHaveProperty('models');
  expect(d.getKey).not.toHaveBeenCalledWith(expect.objectContaining({id:'paid'}));
});
it('prevents bypassing an exhausted provider account using other keys, and uses another verified free account',async()=>{
  const d=deps();d.fetch.mockResolvedValueOnce(new Response(null,{status:429,headers:{'retry-after':'120'}})).mockResolvedValueOnce(answer());
  const r=await routeFreeText(input,[route('1','openrouter','openrouter/free','same'),route('2','openrouter','vendor/model:free','same'),route('3','openrouter','vendor/model:free','different')],d);
  expect(r).toMatchObject({ok:true,routeId:'3'});
  expect(d.fetch).toHaveBeenCalledTimes(2);expect(d.setCooldown).toHaveBeenCalledWith('openrouter','same',1120000);
  expect(d.getKey).not.toHaveBeenCalledWith(expect.objectContaining({id:'2'}));
});
it('keeps account-tier providers disabled without server proof, and denies stale, wrong and restricted evidence',async()=>{
  const d=deps();const g=route('g','gemini','gemini-2.5-flash','google');
  expect(await routeFreeText(input,[g],d)).toMatchObject({ok:false,reason:'NO_FREE_PROVIDER'});
  const evidence:FreeAccountEvidence={accountId:'google',provider:'gemini',keyId:'g',freeModel:g.model,billingImpossible:true,expiresAt:1000100};
  expect(await routeFreeText(input,[g],{...d,verifyFreeAccount:async()=>({...evidence,keyId:'wrong'})})).toMatchObject({ok:false});
  expect(await routeFreeText({...input,classification:'restricted'},[g],{...d,verifyFreeAccount:async()=>evidence})).toMatchObject({ok:false});
  expect(d.fetch).not.toHaveBeenCalled();
  d.fetch.mockResolvedValue(Response.json({candidates:[{content:{parts:[{text:'Public answer'}]}}]}));
  expect(await routeFreeText(input,[g],{...d,verifyFreeAccount:async()=>evidence})).toMatchObject({ok:true,provider:'gemini'});
  expect(d.fetch.mock.calls[0][0]).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent');
  expect(d.fetch.mock.calls[0][1]?.headers).toMatchObject({'x-goog-api-key':'synthetic-key-123'});
});
it('uses restrictive data settings and stops when no free endpoint is available; bounds attempts',async()=>{
  const d=deps();d.fetch.mockResolvedValue(new Response(null,{status:503}));
  const routes=Array.from({length:9},(_,i)=>route(String(i),'openrouter','openrouter/free'));
  expect(await routeFreeText({...input,classification:'restricted'},routes,d)).toMatchObject({ok:false,reason:'SERVICE_UNAVAILABLE'});
  expect(d.fetch).toHaveBeenCalledTimes(3);expect(JSON.parse(String(d.fetch.mock.calls[0][1]?.body))).toMatchObject({provider:{zdr:true,data_collection:'deny'}});
  d.fetch.mockClear();d.cooldownUntil.mockResolvedValue(1000001);
  expect(await routeFreeText(input,routes,d)).toMatchObject({ok:false,reason:'QUOTA_EXHAUSTED'});expect(d.fetch).not.toHaveBeenCalled();
});
it('encrypts distinct randomized envelopes and fails on tampering or moved ciphertext',async()=>{
  const secret=Buffer.alloc(32,42).toString('base64'),id={id:'key1',provider:'openrouter',accountId:'account'};
  const plaintext='synthetic-not-a-real-key';
  const a=await sealProviderKey(secret,id,plaintext),b=await sealProviderKey(secret,id,plaintext);
  expect(a).not.toEqual(b);expect(JSON.stringify(a)).not.toContain(plaintext);
  expect(await openProviderKey(secret,id,a)).toBe(plaintext);
  await expect(openProviderKey(secret,{...id,accountId:'other'},a)).rejects.toThrow('PROVIDER_KEY_UNAVAILABLE');
  await expect(openProviderKey(secret,id,{...a,ciphertext:'A'+a.ciphertext.slice(1,-2)+'BB'})).rejects.toThrow('PROVIDER_KEY_UNAVAILABLE');
  await expect(sealProviderKey('bad-master',id,plaintext)).rejects.toThrow('VAULT_UNAVAILABLE');
});

it('stops all failover on unexpected nonzero billing metadata',async()=>{
  const d=deps();
  d.fetch.mockResolvedValue(Response.json({choices:[{message:{content:'unexpected cost'}}],usage:{cost:0.1}}));
  expect(await routeFreeText(input,[route('a','openrouter','openrouter/free'),route('b','openrouter','openrouter/free')],d)).toMatchObject({ok:false,reason:'SERVICE_UNAVAILABLE'});
  expect(d.fetch).toHaveBeenCalledTimes(1);
  expect(d.setCooldown).toHaveBeenCalledWith('openrouter','a',87400000);
});

it('never follows a redirect on the metadata or model request',async()=>{
  for(const duringMetadata of [true,false]){
    const d=deps();
    if(!duringMetadata)d.fetch.mockResolvedValueOnce(Response.json({data:{limit:0,limit_remaining:0,is_free_tier:true,byok_usage:0,free_model_daily_requests:{remaining:40}}}));
    d.fetch.mockResolvedValueOnce(new Response(null,{status:302,headers:{location:'https://unexpected.invalid'}}));
    expect(await routeFreeText(input,[route('a','openrouter','openrouter/free')],{...d,requireOpenRouterZeroLimit:true})).toMatchObject({ok:false,reason:'SERVICE_UNAVAILABLE'});
    expect(d.fetch).toHaveBeenCalledTimes(duringMetadata?1:2);
    expect(d.fetch.mock.calls.every(([,init])=>init?.redirect==='manual')).toBe(true);
  }
});

it('never routes a stored NVIDIA prototype even if malformed runtime metadata enables it',async()=>{
 const d=deps();
 expect(Object.prototype.hasOwnProperty.call(providerRegistry,'nvidia')).toBe(false);
 const forged={id:'nv',accountId:'synthetic',provider:'nvidia',model:'nvidia/nemotron-3.5-decision-8b',enabled:true,priority:1} as unknown as ProviderRoute;
 expect(await routeFreeText(input,[forged],d)).toMatchObject({ok:false,reason:'NO_FREE_PROVIDER'});
 expect(d.getKey).not.toHaveBeenCalled();expect(d.fetch).not.toHaveBeenCalled();
});


it('keeps unexpected nonzero billing terminal when cooldown persistence fails',async()=>{
 const d=deps();
 d.fetch.mockResolvedValueOnce(Response.json({choices:[{message:{content:'unexpected cost'}}],usage:{cost:0.1}})).mockResolvedValueOnce(answer());
 d.setCooldown.mockRejectedValueOnce(Error('synthetic cooldown storage failure'));
 expect(await routeFreeText(input,[route('a','openrouter','openrouter/free'),route('b','openrouter','openrouter/free')],d)).toEqual({ok:false,reason:'SERVICE_UNAVAILABLE'});
 expect(d.fetch).toHaveBeenCalledTimes(1);
 expect(d.setCooldown).toHaveBeenCalledTimes(1);
 expect(d.getKey).not.toHaveBeenCalledWith(expect.objectContaining({id:'b'}));
});
