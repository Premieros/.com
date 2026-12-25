import {descriptors,valid} from '../../_shared/assistant-tool-contract';
import {searchGuidance} from '../../_shared/assistant-knowledge';
import {openProviderKey,type ProviderEnvelope} from '../../_shared/assistant-provider-vault';
import {routeFreeText,type ProviderRoute} from '../../_shared/assistant-free-router';
type Env={SUPABASE_PUBLISHABLE_KEY?:string;PREMIER_ASSISTANT_VAULT_KEY?:string;PREMIER_ASSISTANT_RUNTIME_TOKEN?:string};
type Obj=Record<string,unknown>;
const origin='https://premieros.pages.dev',upstream='https://hvqlkapynjfjikqithvd.supabase.co/rest/v1/rpc/';
const isObj=(v:unknown):v is Obj=>!!v&&typeof v==='object'&&!Array.isArray(v);
const only=(v:Obj,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(v);
const reply=(body:object,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const enc=new TextEncoder(),dec=new TextDecoder('utf-8',{fatal:true});
const b64=(bytes:Uint8Array)=>btoa(Array.from(bytes,b=>String.fromCharCode(b)).join('')).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
const unb64=(v:string)=>Uint8Array.from(atob(v.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
const nonTool=new Set(['list_branches','whoami','branch_capabilities','operation_status','search_workflow_guidance']);
async function signedKey(proof:string){return crypto.subtle.importKey('raw',enc.encode('premier-web-proposal-v1:'+proof),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
type Proposal={v:1;actor:string;branch:string;tool:string;args:Obj;operation_id:string;exp:number};
async function seal(p:Proposal,proof:string){const b=b64(enc.encode(JSON.stringify(p)));return b+'.'+b64(new Uint8Array(await crypto.subtle.sign('HMAC',await signedKey(proof),enc.encode(b))));}
async function unseal(token:string,proof:string):Promise<Proposal|null>{
  try{
    if(token.length>30000||!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token))return null;
    const [b,sig]=token.split('.');
    if(!await crypto.subtle.verify('HMAC',await signedKey(proof),unb64(sig),enc.encode(b)))return null;
    const p=JSON.parse(dec.decode(unb64(b)));
    if(!isObj(p)||p.v!==1||!uuid(p.actor)||!uuid(p.branch)||!uuid(p.operation_id)||typeof p.tool!=='string'||!isObj(p.args)||typeof p.exp!=='number'||p.exp<Date.now()||p.exp>Date.now()+300000)return null;
    return p as Proposal;
  }catch{return null;}
}
async function body(request:Request):Promise<unknown>{
  if(Number(request.headers.get('content-length'))>36000)throw Error();const reader=request.body?.getReader();if(!reader)throw Error();
  let n=0,s='';const decoder=new TextDecoder('utf-8',{fatal:true});
  try{for(;;){const p=await reader.read();if(p.done)break;n+=p.value.byteLength;if(n>36000){await reader.cancel();throw Error();}s+=decoder.decode(p.value,{stream:true});}return JSON.parse(s+decoder.decode());}finally{reader.releaseLock();}
}
export async function onRequest({request,env}:{request:Request;env:Env}):Promise<Response>{
  if(new URL(request.url).origin!==origin||request.headers.get('origin')!==origin)return reply({success:false,error:'ORIGIN_NOT_ALLOWED'},403);
  if(request.method!=='POST'||!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return reply({success:false,error:'INVALID_REQUEST'},405);
  const authorization=request.headers.get('authorization')||'';
  if(!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>16391)return reply({success:false,error:'UNAUTHORIZED'},401);
  const proof=env.PREMIER_ASSISTANT_RUNTIME_TOKEN,key=env.SUPABASE_PUBLISHABLE_KEY,master=env.PREMIER_ASSISTANT_VAULT_KEY;
  if(!proof||!key||!master)return reply({success:false,error:'ASSISTANT_NOT_CONFIGURED'},503);
  const rpc=async(name:'premier_web_assistant_call'|'premier_web_assistant_query'|'premier_assistant_provider_runtime',args:Obj):Promise<Obj>=>{
    const r=await fetch(upstream+name,{method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),headers:{authorization,apikey:key,'content-type':'application/json'},body:JSON.stringify({...args,p_proof:proof})});
    if(!r.ok)throw Error();const d:unknown=await r.json();if(!isObj(d))throw Error();return d;
  };
  let operationId:string|undefined;
  try{
    const data=await body(request);
    if(!isObj(data)||!uuid(data.branch_id)||!['ask','confirm','status'].includes(String(data.action)))return reply({success:false,error:'INVALID_ARGUMENTS'},400);
    const branch=data.branch_id;
    const call=(tool:string,args:Obj={},op:string|null=null)=>rpc('premier_web_assistant_call',{p_tool:tool,p_branch_id:branch,p_args:args,p_operation_id:op});
    const query=(tool:string,args:Obj)=>rpc('premier_web_assistant_query',{p_tool:tool,p_branch_id:branch,p_args:args});
    const capabilities=await call('branch_capabilities');
    if(capabilities.success!==true||capabilities.branch_id!==branch||!Array.isArray(capabilities.tools))return reply({success:false,error:'BRANCH_NOT_ALLOWED'},403);
    const allowed=new Map<string,boolean>();
    for(const t of capabilities.tools){if(isObj(t)&&typeof t.tool==='string'&&typeof t.write==='boolean')allowed.set(t.tool,t.write);}
    // Decode actor only AFTER signed web user and explicit branch are verified.
    const claims=JSON.parse(dec.decode(unb64(authorization.split('.')[1])));
    if(!isObj(claims)||!uuid(claims.sub))return reply({success:false,error:'UNAUTHORIZED'},401);
    const actor=claims.sub;
    if(data.action==='status'){
      if(!only(data,['action','branch_id','operation_id'])||!uuid(data.operation_id))return reply({success:false,error:'INVALID_ARGUMENTS'},400);
      operationId=data.operation_id;const outcome=await call('operation_status',{},operationId);
      return reply({kind:'outcome',operation_id:operationId,success:outcome.success===true,result:outcome});
    }
    if(data.action==='confirm'){
      if(!only(data,['action','branch_id','proposal'])||typeof data.proposal!=='string')return reply({success:false,error:'INVALID_ARGUMENTS'},400);
      const p=await unseal(data.proposal,proof);
      if(!p||p.actor!==actor||p.branch!==branch||allowed.get(p.tool)!==true)return reply({success:false,error:'PROPOSAL_UNAVAILABLE'},403);
      operationId=p.operation_id;const d=descriptors.find(t=>t.name===p.tool);
      if(!d||d.annotations.readOnlyHint||!valid(d.inputSchema,{...p.args,branch_id:branch,operation_id:p.operation_id}))return reply({success:false,error:'INVALID_ARGUMENTS'},400);
      const result=await call(p.tool,p.args,p.operation_id);
      return reply({kind:'outcome',operation_id:p.operation_id,success:result.success===true,result});
    }
    if(!only(data,['action','branch_id','message','external_consent'])||typeof data.message!=='string'||data.message.trim().length<2||data.message.length>1600||data.external_consent!==true)return reply({success:false,error:'CONSENT_OR_MESSAGE_REQUIRED'},400);
    const authorized=descriptors.filter(t=>allowed.has(t.name)&&allowed.get(t.name)===!t.annotations.readOnlyHint&&!nonTool.has(t.name));
    const catalog=authorized.map(t=>{const req=t.inputSchema.required.filter(k=>k!=='branch_id'&&k!=='operation_id');const opt=Object.keys(t.inputSchema.properties).filter(k=>k!=='branch_id'&&k!=='operation_id'&&!req.includes(k));return t.name+'('+req.join(',')+(opt.length?'; optional '+opt.join(','):'')+')';}).join('\n');
    const system='Premier support. Answer in user language; use English digits. Return ONLY JSON: {"kind":"answer","text":"generic guidance or clarifying question"} OR {"kind":"action","tool":"exact tool name","args":{}}. Never invent IDs, prices, permissions or claim a record changed. If input or intent is missing, ask. Branch and operation ID are server-owned; do not include either. Confirmation fields only if user explicitly requested. Allowed tool names (required; optional):\n'+catalog;
    if(system.length>4000)return reply({success:false,error:'TOOL_CATALOG_TOO_LARGE'},503);
    const runtime=(action:string,args:Obj={})=>rpc('premier_assistant_provider_runtime',{p_branch_id:branch,p_action:action,p_args:args});
    const config=await runtime('routes');
    if(config.success!==true||config.branch_id!==branch||!Array.isArray(config.routes))return reply({success:false,error:'ASSISTANT_NOT_CONFIGURED'},503);
    const routes=config.routes.filter(isObj).filter(x=>uuid(x.id)&&x.provider==='openrouter'&&typeof x.account_id==='string'&&typeof x.model==='string'&&typeof x.priority==='number'&&x.enabled===true).map(x=>({id:x.id as string,provider:'openrouter' as const,accountId:x.account_id as string,model:x.model as string,priority:x.priority as number,enabled:true})) satisfies ProviderRoute[];
    const reservations=new Map<string,string>();
    let quotaError=false;
    const result=await routeFreeText({system,prompt:data.message,classification:'restricted'},routes,{
      fetch:(input,init)=>globalThis.fetch(input,init),now:Date.now,requireOpenRouterZeroLimit:true,cooldownUntil:async()=>Number(config.cooldown_until_ms)||0,
      setCooldown:async(provider,accountId,until)=>{const rid=reservations.get(provider+':'+accountId);if(rid)await runtime('cooldown',{request_id:rid,until_ms:until});},
      getKey:async(route)=>{
        const rid=crypto.randomUUID(),claim=await runtime('claim',{request_id:rid,key_id:route.id});
        if(claim.error==='QUOTA_EXHAUSTED'||claim.error==='USER_QUOTA_EXHAUSTED')quotaError=true;
        if(claim.success!==true||claim.branch_id!==branch||claim.key_id!==route.id||claim.provider!==route.provider||claim.account_id!==route.accountId||claim.model!==route.model||!isObj(claim.envelope))return null;
        reservations.set(route.provider+':'+route.accountId,rid);
        return openProviderKey(master,{id:route.id,provider:route.provider,accountId:route.accountId},claim.envelope as ProviderEnvelope);
      }
    });
    if(result.ok===false)return reply({success:false,error:quotaError?'QUOTA_EXHAUSTED':result.reason,kind:'guide',guidance:searchGuidance(data.message,new Set(allowed.keys()))},503);
    let suggested:unknown;try{suggested=JSON.parse(result.text);}catch{return reply({success:false,error:'MODEL_RESPONSE_INVALID'},422);}
    if(!isObj(suggested))return reply({success:false,error:'MODEL_RESPONSE_INVALID'},422);
    if(suggested.kind==='answer'&&only(suggested,['kind','text'])&&typeof suggested.text==='string'&&suggested.text.length<=2000)return reply({success:true,kind:'advice',text:suggested.text});
    if(suggested.kind!=='action'||!only(suggested,['kind','tool','args'])||typeof suggested.tool!=='string'||!isObj(suggested.args)||!allowed.has(suggested.tool)||nonTool.has(suggested.tool)||'branch_id' in suggested.args||'operation_id' in suggested.args)return reply({success:false,error:'MODEL_ACTION_NOT_ALLOWED'},422);
    const spec=authorized.find(x=>x.name===suggested.tool);if(!spec)return reply({success:false,error:'MODEL_ACTION_NOT_ALLOWED'},422);
    const args=suggested.args;
    if(spec.annotations.readOnlyHint){
      if(!valid(spec.inputSchema,{...args,branch_id:branch}))return reply({success:false,error:'MODEL_ARGUMENTS_INVALID'},422);
      const value=spec.name==='expense_context'?await call(spec.name,args):await query(spec.name,args);
      return reply({kind:'read',success:value.success===true,tool:spec.name,result:value});
    }
    const op=crypto.randomUUID();
    if(!valid(spec.inputSchema,{...args,branch_id:branch,operation_id:op}))return reply({success:false,error:'MODEL_ARGUMENTS_INVALID'},422);
    const proposal=await seal({v:1,actor,branch,tool:spec.name,args,operation_id:op,exp:Date.now()+300000},proof);
    return reply({success:true,kind:'proposal',tool:spec.name,args,operation_id:op,proposal});
  }catch{return reply({success:false,error:operationId?'OUTCOME_UNCONFIRMED':'ASSISTANT_UNAVAILABLE',...(operationId?{operation_id:operationId}:{})},503);}
}
