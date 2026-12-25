import {openProviderKey,type ProviderEnvelope} from '../../_shared/assistant-provider-vault';
import {routeFreeText,type ProviderRoute,type ProviderDiagnostic} from '../../_shared/assistant-free-router';

const origin='https://premieros.pages.dev';
const upstream='https://hvqlkapynjfjikqithvd.supabase.co/rest/v1/rpc/premier_assistant_provider_probe';
type Env={PREMIER_ASSISTANT_RUNTIME_TOKEN?:string;PREMIER_ASSISTANT_VAULT_KEY?:string;SUPABASE_PUBLISHABLE_KEY?:string};
const reply=(body:object,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const permittedErrors=['NOT_ALLOWED','STALE_PROVIDER','QUOTA_EXHAUSTED','PROVIDER_REQUIRES_BILLING_PROOF','INVALID_ARGUMENTS','PROBE_NOT_PENDING'];
export async function onRequest({request,env}:{request:Request;env:Env}):Promise<Response>{
  if(new URL(request.url).origin!==origin||request.headers.get('origin')!==origin)return reply({success:false,error:'ORIGIN_NOT_ALLOWED'},403);
  if(request.method!=='POST'||!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return reply({success:false,error:'INVALID_REQUEST'},405);
  const authorization=request.headers.get('authorization')||'';
  if(!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>16391)return reply({success:false,error:'NOT_ALLOWED'},401);
  const proof=env.PREMIER_ASSISTANT_RUNTIME_TOKEN,master=env.PREMIER_ASSISTANT_VAULT_KEY,api=env.SUPABASE_PUBLISHABLE_KEY;
  if(!proof||!master||!api)return reply({success:false,error:'ASSISTANT_NOT_CONFIGURED'},503);
  async function rpc(action:string,args:object){const r=await fetch(upstream,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{authorization,apikey:api!,'content-type':'application/json'},body:JSON.stringify({p_proof:proof,p_action:action,p_args:args})});if(!r.ok)throw Error();const v:unknown=await r.json();if(!object(v))throw Error();return v;}
  function fail(v:Record<string,unknown>){const error=permittedErrors.includes(String(v.error))?String(v.error):'VERIFICATION_UNAVAILABLE';return reply({success:false,error},error==='NOT_ALLOWED'?403:409);}
  try{
    if(Number(request.headers.get('content-length'))>1024)return reply({success:false,error:'INVALID_ARGUMENTS'},400);
    const reader=request.body?.getReader();if(!reader)throw Error();
    const decoder=new TextDecoder('utf-8',{fatal:true});let length=0,text='';
    try{for(;;){const c=await reader.read();if(c.done)break;length+=c.value.byteLength;if(length>1024){await reader.cancel();throw Error();}text+=decoder.decode(c.value,{stream:true});}text+=decoder.decode();}finally{reader.releaseLock();}
    const body:unknown=JSON.parse(text);
    if(!object(body)||Object.keys(body).some(k=>!['action','id','version'].includes(k)))return reply({success:false,error:'INVALID_ARGUMENTS'},400);
    if(body.action==='states'&&Object.keys(body).length===1){
      const v=await rpc('states',{});if(v.success!==true)return fail(v);
      if(!Array.isArray(v.states)||v.states.length>48)return reply({success:false,error:'VERIFICATION_UNAVAILABLE'},503);
      return reply({success:true,states:v.states.filter(object).map(s=>({id:s.id,version:s.version,active:s.active===true}))});
    }
    if(!['verify','deactivate'].includes(String(body.action))||!uuid(body.id)||!Number.isInteger(body.version)||Number(body.version)<1)return reply({success:false,error:'INVALID_ARGUMENTS'},400);
    const id=body.id,version=Number(body.version),args={key_id:id,version};
    if(body.action==='deactivate'){const v=await rpc('deactivate',args);if(v.success!==true)return fail(v);return reply({success:true,id,version,active:false});}
    const request_id=crypto.randomUUID(),claim=await rpc('start',{...args,request_id});
    if(claim.success!==true)return fail(claim);
    let passed=false,cooldownUntil=0;
    let detail:ProviderDiagnostic|'VAULT_KEY_UNAVAILABLE'|'VERIFICATION_UNAVAILABLE'='VERIFICATION_UNAVAILABLE';
    if(claim.id===id&&claim.version===version&&claim.provider==='openrouter'&&typeof claim.model==='string'&&typeof claim.account_id==='string'&&object(claim.envelope)){
      const route:ProviderRoute={id,provider:'openrouter',accountId:claim.account_id,model:claim.model,priority:1,enabled:true};
      try{
        detail='VAULT_KEY_UNAVAILABLE';
        const key=await openProviderKey(master,{id,provider:'openrouter',accountId:route.accountId},claim.envelope as ProviderEnvelope);
        detail='VERIFICATION_UNAVAILABLE';
        // Only a fixed, synthetic message. No customer, user, organization,
        // branch or ERP record is ever supplied for provider verification.
        const result=await routeFreeText({system:'Reply with the word OK only.',prompt:'Synthetic connection check.',classification:'restricted'},[route],{fetch:(input,init)=>globalThis.fetch(input,init),now:Date.now,requireOpenRouterZeroLimit:true,cooldownUntil:async()=>0,setCooldown:async(_provider,_account,until)=>{cooldownUntil=until;},getKey:async()=>key,onDiagnostic:value=>{detail=value;}});
        passed=result.ok;
      }catch{/* Never reveal key, envelope, provider response, or error body. */}
    }
    const finished=await rpc('finish',{...args,request_id,passed,...(cooldownUntil>0?{cooldown_until_ms:cooldownUntil}:{})});
    if(finished.success!==true)return fail(finished);
    if(!passed||finished.active!==true)return reply({success:false,error:'FREE_ROUTE_UNAVAILABLE',detail},409);
    return reply({success:true,id,version,active:true});
  }catch{return reply({success:false,error:'VERIFICATION_UNCONFIRMED'},503);}
}
