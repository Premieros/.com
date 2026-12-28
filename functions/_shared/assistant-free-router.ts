// Provider-specific, server-only policy. Never interpret a model's name or a
// user's claim that an API key is free as a general billing guarantee.
export const providerRegistry={
  openrouter:{label:'OpenRouter',policy:'request_zero_price' as const,endpoint:'https://openrouter.ai/api/v1/chat/completions'},
  gemini:{label:'Google Gemini',policy:'verified_unbilled_account' as const,endpoint:'https://generativelanguage.googleapis.com/v1beta/models'},
  groq:{label:'Groq',policy:'verified_unbilled_account' as const,endpoint:'https://api.groq.com/openai/v1/chat/completions'},
} as const;
export type ProviderId=keyof typeof providerRegistry;
export type ProviderRoute={id:string;provider:ProviderId;accountId:string;model:string;priority:number;enabled:boolean};
// Only a trusted server-side verifier of the actual provider account and key
// can create this proof; a checkbox, UI request or model output cannot.
export type FreeAccountEvidence={accountId:string;provider:'gemini'|'groq';keyId:string;freeModel:string;billingImpossible:true;expiresAt:number};
type ProviderResult={ok:true;text:string;provider:ProviderId;routeId:string}|{ok:false;reason:'NO_FREE_PROVIDER'|'QUOTA_EXHAUSTED'|'SERVICE_UNAVAILABLE'|'INVALID_REQUEST'};
// Only fixed diagnostic categories; no key, provider body or request content.
export type ProviderDiagnostic='KEY_REQUEST_REJECTED'|'KEY_BUDGET_UNVERIFIED'|'KEY_FREE_TIER_UNVERIFIED'|'KEY_BYOK_UNVERIFIED'|'FREE_QUOTA_UNVERIFIED'|'FREE_QUOTA_EXHAUSTED'|'MODEL_REQUEST_REJECTED'|'MODEL_RESPONSE_INVALID'|'PROVIDER_TRANSPORT_FAILED'|'NONZERO_COST_REJECTED';
type Dependencies={
  onDiagnostic?:(detail:ProviderDiagnostic)=>void;
  fetch:typeof fetch;
  getKey:(route:ProviderRoute)=>Promise<string|null>;
  // No verifier is installed by default. Until there is a provider-backed
  // no-billing guarantee, account-only adapters stay configured but inactive.
  verifyFreeAccount?:(route:ProviderRoute)=>Promise<FreeAccountEvidence|null>;
  // Production callers require authoritative key metadata in addition to
  // the request-level price cap. Test-only router fixtures can omit this.
  requireOpenRouterZeroLimit?:boolean;
  cooldownUntil:(provider:ProviderId,accountId:string)=>Promise<number>;
  setCooldown:(provider:ProviderId,accountId:string,until:number)=>Promise<void>;
  now:()=>number;
};
const permittedModel=/^[a-zA-Z0-9._:/-]{1,160}$/;
const freeOpenRouter=(model:string)=>model==='openrouter/free'||/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+:free$/.test(model);
const safeMessage=(x:unknown)=>typeof x==='string'&&x.trim().length>0&&x.length<=4000;
const requestLimit=3;
const maxTokens=500;
function retryAfter(r:Response,now:number){
  const header=r.headers.get('retry-after')||'';
  const seconds=/^\d+$/.test(header)?Number(header):NaN;
  const date=Date.parse(header);
  return Math.max(now+60000,Math.min(now+86400000,Number.isFinite(seconds)?now+seconds*1000:Number.isFinite(date)?date:now+300000));
}
function validProof(route:ProviderRoute,e:FreeAccountEvidence|null,now:number){
  return !!e&&e.accountId===route.accountId&&e.provider===route.provider&&e.keyId===route.id&&e.freeModel===route.model&&e.billingImpossible===true&&e.expiresAt>now&&e.expiresAt<=now+300000;
}
function request(route:ProviderRoute,key:string,system:string,prompt:string,restricted:boolean):{url:string;body:object;headers:Record<string,string>}{
  if(route.provider==='gemini'){
    return {url:providerRegistry.gemini.endpoint+'/'+encodeURIComponent(route.model)+':generateContent',
      headers:{'Content-Type':'application/json','x-goog-api-key':key},body:{systemInstruction:{parts:[{text:system}]},contents:[{role:'user',parts:[{text:prompt}]}],generationConfig:{maxOutputTokens:maxTokens}}};
  }
  return {url:providerRegistry[route.provider].endpoint,headers:{'Content-Type':'application/json',Authorization:'Bearer '+key},
    body:{model:route.model,messages:[{role:'system',content:system},{role:'user',content:prompt}],max_tokens:maxTokens,stream:false,
      ...(route.provider==='openrouter'?{provider:{max_price:{prompt:0,completion:0,request:0,image:0},data_collection:'deny',...(restricted?{zdr:true}:{}),require_parameters:true}}:{})}};
}
function extract(route:ProviderRoute,data:unknown):string|null{
  if(!data||typeof data!=='object')return null;
  const d=data as {choices?:{message?:{content?:unknown}}[];candidates?:{content?:{parts?:{text?:unknown}[]}}[];usage?:{cost?:unknown};error?:unknown};
  if(d.error)return null;
  // The request cap is primary; an unexpected nonzero cost must fail closed.
  if(route.provider==='openrouter'&&d.usage?.cost!==undefined&&Number(d.usage.cost)!==0)return null;
  const value=route.provider==='gemini'?d.candidates?.[0]?.content?.parts?.map(p=>typeof p.text==='string'?p.text:'').join(''):d.choices?.[0]?.message?.content;
  return safeMessage(value)?String(value):null;
}
// Not an API endpoint; a caller must independently enforce authentication,
// tenant and branch access, data classification, and user consent. No raw
// records, credentials or sensitive prompts to account-only free services.
export async function routeFreeText(input:{system:string;prompt:string;classification:'public'|'restricted'},routes:ProviderRoute[],deps:Dependencies):Promise<ProviderResult>{
  if(!safeMessage(input.system)||!safeMessage(input.prompt)||!['public','restricted'].includes(input.classification))return {ok:false,reason:'INVALID_REQUEST'};
  const candidates=routes.filter(r=>r.enabled&&Object.prototype.hasOwnProperty.call(providerRegistry,r.provider)&&permittedModel.test(r.model)&&Number.isFinite(r.priority))
    .sort((a,b)=>a.priority-b.priority||a.id.localeCompare(b.id)).slice(0,48);
  let tried=0,quota=false,unavailable=false;
  const exhausted=new Set<string>();
  for(const route of candidates){
    if(tried>=requestLimit)break;
    const account=route.provider+':'+route.accountId;
    if(exhausted.has(account))continue;
    try{
      if(await deps.cooldownUntil(route.provider,route.accountId)>deps.now()){quota=true;continue;}
      if(route.provider==='openrouter'){if(!freeOpenRouter(route.model))continue;}
      else{
        if(input.classification!=='public'||!deps.verifyFreeAccount)continue;
        if(!validProof(route,await deps.verifyFreeAccount(route),deps.now()))continue;
        if(route.provider==='gemini'&&!/^gemini-[a-z0-9.-]+$/.test(route.model))continue;
      }
      const key=await deps.getKey(route);
      if(!key||/[\r\n]/.test(key))continue;
      // Never follow redirects: the provider headers carry a confidential key.
      // Manual 3xx responses fail the existing !ok checks on every runtime.
      if(route.provider==='openrouter'&&deps.requireOpenRouterZeroLimit){
        const status=await deps.fetch('https://openrouter.ai/api/v1/key',{method:'GET',headers:{Authorization:'Bearer '+key},signal:AbortSignal.timeout(5000),redirect:'manual'});
        if(status.status===429||status.status===402){deps.onDiagnostic?.('FREE_QUOTA_EXHAUSTED');quota=true;exhausted.add(account);await deps.setCooldown(route.provider,route.accountId,retryAfter(status,deps.now()));continue;}
        if(!status.ok){deps.onDiagnostic?.('KEY_REQUEST_REJECTED');unavailable=true;continue;}
        const proof=await status.json() as {data?:{limit?:unknown;limit_remaining?:unknown;is_free_tier?:unknown;byok_usage?:unknown;free_model_daily_requests?:{remaining?:unknown}}};
        const d=proof?.data;
        if(d?.limit!==0||d.limit_remaining!==0){deps.onDiagnostic?.('KEY_BUDGET_UNVERIFIED');unavailable=true;continue;}
        if(d.is_free_tier!==true){deps.onDiagnostic?.('KEY_FREE_TIER_UNVERIFIED');unavailable=true;continue;}
        if(d.byok_usage!==0){deps.onDiagnostic?.('KEY_BYOK_UNVERIFIED');unavailable=true;continue;}
        const remaining=d.free_model_daily_requests?.remaining;
        if(typeof remaining!=='number'||!Number.isInteger(remaining)){deps.onDiagnostic?.('FREE_QUOTA_UNVERIFIED');quota=true;exhausted.add(account);continue;}
        if(remaining<=0){deps.onDiagnostic?.('FREE_QUOTA_EXHAUSTED');quota=true;exhausted.add(account);continue;}
      }
      const req=request(route,key,input.system,input.prompt,input.classification==='restricted');
      tried++;
      const abort=new AbortController(),timeout=setTimeout(()=>abort.abort(),8000);
      let response:Response;
      try{
        response=await deps.fetch(req.url,{method:'POST',headers:req.headers,body:JSON.stringify(req.body),signal:abort.signal,redirect:'manual'});
        if(response.status===429||response.status===402){
          deps.onDiagnostic?.('FREE_QUOTA_EXHAUSTED');quota=true;exhausted.add(account);await deps.setCooldown(route.provider,route.accountId,retryAfter(response,deps.now()));continue;
        }
        if(!response.ok){deps.onDiagnostic?.('MODEL_REQUEST_REJECTED');unavailable=true;continue;}
        const data:unknown=await response.json();
        if(route.provider==='openrouter'&&data&&typeof data==='object'){
          const cost=(data as {usage?:{cost?:unknown}}).usage?.cost;
          if(cost!==undefined&&Number(cost)!==0){
            // A violated zero-price contract must not cause another request.
            deps.onDiagnostic?.('NONZERO_COST_REJECTED');
            try{await deps.setCooldown(route.provider,route.accountId,deps.now()+86400000);}catch{/* Billing rejection remains terminal even when cooldown storage is unavailable. */}
            return {ok:false,reason:'SERVICE_UNAVAILABLE'};
          }
        }
        const text=extract(route,data);
        if(text)return {ok:true,text,provider:route.provider,routeId:route.id};
        deps.onDiagnostic?.('MODEL_RESPONSE_INVALID');unavailable=true;
      } finally {clearTimeout(timeout);}
    }catch{deps.onDiagnostic?.('PROVIDER_TRANSPORT_FAILED');unavailable=true;}
  }
  return {ok:false,reason:quota?'QUOTA_EXHAUSTED':unavailable?'SERVICE_UNAVAILABLE':'NO_FREE_PROVIDER'};
}
