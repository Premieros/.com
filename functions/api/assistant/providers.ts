import {sealProviderKey} from '../../_shared/assistant-provider-vault';
import {providerRegistry} from '../../_shared/assistant-free-router';
import {isNvidiaPrototypeModel} from '../../../src/lib/assistantPrototypeModels';
type Env={PREMIER_ASSISTANT_VAULT_KEY?:string;SUPABASE_PUBLISHABLE_KEY?:string};
const origin='https://premieros.pages.dev';
const upstream='https://hvqlkapynjfjikqithvd.supabase.co/rest/v1/rpc/premier_assistant_provider_manage';
const response=(body:object,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json;charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const keysOnly=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).every(k=>keys.includes(k));
const validUuid=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(v);
const bounded=(v:unknown,n:number):v is string=>typeof v==='string'&&v.trim()===v&&v.length>0&&v.length<=n;
async function readBody(request:Request){
  if(Number(request.headers.get('content-length'))>4096)throw Error();
  const reader=request.body?.getReader();if(!reader)throw Error();
  const decoder=new TextDecoder('utf-8',{fatal:true});let length=0,content='';
  try{for(;;){const c=await reader.read();if(c.done)break;length+=c.value.byteLength;if(length>4096){await reader.cancel();throw Error();}content+=decoder.decode(c.value,{stream:true});}return JSON.parse(content+decoder.decode());}finally{reader.releaseLock();}
}
export async function onRequest({request,env}:{request:Request;env:Env}):Promise<Response>{
  if(new URL(request.url).origin!==origin||request.headers.get('origin')!==origin)return response({success:false,error:'ORIGIN_NOT_ALLOWED'},403);
  if(request.method!=='POST'||!/^application\/json(?:;|$)/i.test(request.headers.get('content-type')||''))return response({success:false,error:'INVALID_REQUEST'},405);
  const authorization=request.headers.get('authorization')||'';
  if(!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>16391)return response({success:false,error:'NOT_ALLOWED'},401);
  if(!env.SUPABASE_PUBLISHABLE_KEY||!env.PREMIER_ASSISTANT_VAULT_KEY)return response({success:false,error:'VAULT_NOT_CONFIGURED'},503);
  try{
    const body:unknown=await readBody(request);
    if(!object(body)||!keysOnly(body,['action','args'])||!object(body.args))return response({success:false,error:'INVALID_ARGUMENTS'},400);
    const args=body.args;let payload:object={};
    if(body.action==='list'){if(Object.keys(args).length)return response({success:false,error:'INVALID_ARGUMENTS'},400);}
    else if(body.action==='set_model'){
      if(!keysOnly(args,['id','version','model'])||!validUuid(args.id)||!Number.isInteger(args.version)||Number(args.version)<1||Number(args.version)>=999999999||!bounded(args.model,160))return response({success:false,error:'INVALID_ARGUMENTS'},400);
      if(args.model!=='openrouter/free'&&!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+:free$/.test(args.model))return response({success:false,error:'FREE_MODEL_REQUIRED'},400);
      payload={id:args.id,version:args.version,model:args.model};
    }
    else if(body.action==='remove'||body.action==='save'){
      if(!validUuid(args.id)||!Number.isInteger(args.version)||Number(args.version)<0||Number(args.version)>999999999)return response({success:false,error:'INVALID_ARGUMENTS'},400);
      if(body.action==='remove'){
        if(!keysOnly(args,['id','version']))return response({success:false,error:'INVALID_ARGUMENTS'},400);
        payload={id:args.id,version:args.version};
      }else{
        if(!keysOnly(args,['id','version','provider','account_id','label','model','priority','key'])||
          typeof args.provider!=='string'||!(Object.prototype.hasOwnProperty.call(providerRegistry,args.provider)||args.provider==='nvidia')||
          !bounded(args.account_id,100)||!bounded(args.label,100)||!bounded(args.model,160)||
          !/^[a-zA-Z0-9._:/-]+$/.test(args.model)||!Number.isInteger(args.priority)||Number(args.priority)<1||Number(args.priority)>1000||
          !bounded(args.key,512))return response({success:false,error:'INVALID_ARGUMENTS'},400);
        if(args.provider==='openrouter'&&args.model!=='openrouter/free'&&!/^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+:free$/.test(args.model))return response({success:false,error:'FREE_MODEL_REQUIRED'},400);
        if(args.provider==='nvidia'&&(!isNvidiaPrototypeModel(args.model)||!/^nvapi-[a-zA-Z0-9_-]{20,}$/.test(args.key)))return response({success:false,error:'INVALID_ARGUMENTS'},400);
        const envelope=await sealProviderKey(env.PREMIER_ASSISTANT_VAULT_KEY,{id:args.id,provider:args.provider,accountId:args.account_id},args.key);
        payload={id:args.id,version:args.version,provider:args.provider,account_id:args.account_id,label:args.label,model:args.model,priority:args.priority,envelope};
      }
    }else return response({success:false,error:'INVALID_ARGUMENTS'},400);
    // No service role. The user JWT is verified by Supabase before the stored
    // function independently checks the current super_admin role and live session.
    const res=await fetch(upstream,{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{authorization,apikey:env.SUPABASE_PUBLISHABLE_KEY,'content-type':'application/json'},body:JSON.stringify({p_action:body.action,p_args:payload})});
    if(!res.ok)return response({success:false,error:res.status===401||res.status===403?'NOT_ALLOWED':'VAULT_UNAVAILABLE'},res.status===401||res.status===403?403:503);
    const v:unknown=await res.json();
    if(!object(v))return response({success:false,error:'VAULT_UNAVAILABLE'},503);
    if(v.success!==true)return response({success:false,error:['NOT_ALLOWED','STALE_PROVIDER','PROVIDER_LIMIT','INVALID_ARGUMENTS'].includes(String(v.error))?v.error:'VAULT_UNAVAILABLE'},v.error==='NOT_ALLOWED'?403:409);
    // Project only known metadata fields; never relay ciphertext or arbitrary upstream response.
    if(body.action==='list'){
      if(!Array.isArray(v.rows)||v.rows.length>48)return response({success:false,error:'VAULT_UNAVAILABLE'},503);
      const rows=v.rows.filter(object).map(r=>({id:r.id,provider:r.provider,account_id:r.account_id,label:r.label,model:r.model,priority:r.priority,version:r.version,updated_at:r.updated_at,status:'awaiting_verification'}));
      return response({success:true,rows});
    }
    if(v.id!==args.id||((body.action==='save'||body.action==='set_model')&&!Number.isInteger(v.version))||(body.action==='remove'&&v.removed!==true))return response({success:false,error:'OUTCOME_UNCONFIRMED'},503);
    if(body.action==='set_model'&&(v.version!==Number(args.version)+1||v.active!==false))return response({success:false,error:'OUTCOME_UNCONFIRMED'},503);
    return response({success:true,id:v.id,...(body.action==='save'?{version:v.version}:body.action==='set_model'?{version:v.version,active:false}:{removed:true})});
  }catch{return response({success:false,error:'OUTCOME_UNCONFIRMED'},503);}
}
