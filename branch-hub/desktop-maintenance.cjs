'use strict';
// Native main-process client. One fixed, protected HTTPS origin, no redirects,
// cookies, manager JWT, or arbitrary endpoints. Network failure does not
// invalidate an existing offline lease or extend its expiry.
const {httpsOrigin}=require('./maintenance-proof.cjs');
const MAX_RESPONSE=256*1024;
async function readResponse(res){
 if(res.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||!res.body)throw Error('MAINTENANCE_INVALID_RESPONSE');
 const size=res.headers.get('content-length');
 if(size!==null&&(!/^\d+$/.test(size)||Number(size)>MAX_RESPONSE))throw Error('MAINTENANCE_INVALID_RESPONSE');
 const reader=res.body.getReader();let length=0;const chunks=[];
 try{
  while(true){
   const {value,done}=await reader.read();if(done)break;
   length+=value.byteLength;if(length>MAX_RESPONSE){await reader.cancel();throw Error('MAINTENANCE_INVALID_RESPONSE');}
   chunks.push(Buffer.from(value));
  }
 }finally{reader.releaseLock();}
 try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}
 catch{throw Error('MAINTENANCE_INVALID_RESPONSE');}
}
async function requestMaintenance(proof,{fetchImpl=globalThis.fetch,signal}={}){
 if(!httpsOrigin(proof?.origin))throw Error('MAINTENANCE_HTTPS_REQUIRED');
 const timeout=AbortSignal.timeout(12000);
 const combined=signal?AbortSignal.any([signal,timeout]):timeout;
 let response;
 try{
  response=await fetchImpl(proof.origin+'/api/local-hub/v1/hub/maintenance',{method:'POST',redirect:'error',
   credentials:'omit',cache:'no-store',headers:{origin:proof.origin,'content-type':'application/json',accept:'application/json'},
   body:JSON.stringify(proof),signal:combined});
  if(!response.ok){
   // Do not trust unverified server text as an authority change.
   if(response.body)await response.body.cancel().catch(()=>{});
   return {kind:response.status===403?'denied':response.status===404?'disabled':response.status===429?'limited':'unavailable'};
  }
  const value=await readResponse(response);
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('MAINTENANCE_INVALID_RESPONSE');
  return {kind:'received',value};
 }catch{return {kind:'unavailable'};}
}
function createMaintenanceLoop({store,applyAuthority,prepareSuspensionAck,onChange=()=>{},request=requestMaintenance,
 intervalMs=15*60000,retryMs=60000}={}){
 if(!store||typeof applyAuthority!=='function'||!Number.isSafeInteger(intervalMs)||intervalMs<60000||
  !Number.isSafeInteger(retryMs)||retryMs<60000)throw Error('INVALID_MAINTENANCE_CONFIG');
 let timer=null,active=null,enabled=false,controller=null;
 const publish=state=>{try{onChange(Object.freeze(state));}catch{}return state;};
 async function run(){
  if(active)return active;
  controller=new AbortController();
  const signal=controller.signal;
  active=(async()=>{
   async function acknowledge(){
    if(!prepareSuspensionAck)return publish({kind:'suspended'});
    try{
     const proof=await prepareSuspensionAck();
     if(!proof)return publish({kind:'suspended-pending'});
     const response=await request(proof,{signal});
     if(signal.aborted)return {kind:'stopped'};
     return publish({kind:response.kind==='received'&&response.value?.acknowledged===true&&response.value.suspensionId===proof.suspensionId?'suspended-acknowledged':'suspended-pending'});
    }catch{return publish({kind:'suspended-pending'});}
   }
   let proof;
   try{proof=store.maintenanceRequest();}
   catch(e){return e?.message==='HUB_CENTRALLY_SUSPENDED'?acknowledge():publish({kind:'blocked'});}
   if(!proof)return publish({kind:'not-configured'});
   const result=await request(proof,{signal});
   if(signal.aborted)return {kind:'stopped'};
   if(result.kind!=='received')return publish({kind:result.kind});
   try{
    // The protected store validates signatures, current binding and rollback
    // high-water. No unverified response is ever treated as successful.
    const resultState=await applyAuthority(result.value);
    if(resultState.code==='HUB_CENTRALLY_SUSPENDED')return acknowledge();
    return publish({kind:resultState.kind==='running'?'refreshed':'blocked'});
   }catch{return publish({kind:'blocked'});}
  })().catch(()=>publish({kind:'unavailable'}));
  try{return await active;}finally{active=null;controller=null;}
 }
 function schedule(delay){
  if(!enabled)return;
  if(timer!==null)clearTimeout(timer);
  timer=setTimeout(async()=>{
   timer=null;const result=await run();
   if(['suspended','suspended-acknowledged'].includes(result.kind)){enabled=false;return;}
   schedule(['refreshed','not-configured','disabled','denied'].includes(result.kind)?intervalMs:retryMs);
  },delay);
  timer.unref?.();
 }
 function start(){if(enabled)return;enabled=true;schedule(0);}
 async function stop(){enabled=false;if(timer!==null)clearTimeout(timer);timer=null;controller?.abort();if(active)await active;}
 return Object.freeze({start,stop,run});
}
module.exports={requestMaintenance,createMaintenanceLoop};
