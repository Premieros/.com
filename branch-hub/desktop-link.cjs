'use strict';
const {httpsOrigin}=require('./maintenance-proof.cjs');
const MAX=256*1024;
async function requestLink(proof,{fetchImpl=globalThis.fetch,signal}={}){
 if(!httpsOrigin(proof?.origin))throw Error('HUB_LINK_HTTPS_REQUIRED');
 const timeout=AbortSignal.timeout(12000);
 try{
  const response=await fetchImpl(proof.origin+'/api/local-hub/v1/hub/link',{method:'POST',redirect:'error',credentials:'omit',cache:'no-store',
   signal:signal?AbortSignal.any([signal,timeout]):timeout,
   headers:{origin:proof.origin,'content-type':'application/json',accept:'application/json'},body:JSON.stringify(proof)});
  if(!response.ok){
   await response.body?.cancel().catch(()=>{});
   return {kind:response.status===404?'disabled':response.status===429?'limited':response.status===409?'review':'unavailable'};
  }
  if(response.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json'||!response.body)return {kind:'unavailable'};
  const reader=response.body.getReader();let length=0;const chunks=[];
  try{while(true){const {value,done}=await reader.read();if(done)break;length+=value.byteLength;
   if(length>MAX){await reader.cancel();return {kind:'unavailable'};}chunks.push(Buffer.from(value));}}
  finally{reader.releaseLock();}
  const value=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));
  if(!value||!['pending','approved','stopped'].includes(value.state))return {kind:'unavailable'};
  return {kind:value.state,value};
 }catch{return {kind:'unavailable'};}
}
function createDesktopLinkFlow({store,request=requestLink,onChange=()=>{},onApproved=async()=>{},intervalMs=5000}={}){
 if(!store||!Number.isSafeInteger(intervalMs)||intervalMs<3000)throw Error('INVALID_HUB_LINK_CONFIG');
 let timer=null,active=null,enabled=false,controller=null;
 const publish=state=>{try{onChange(state);}catch{}return state;};
 async function run(operation){
  if(active)return active;
  controller=new AbortController();const signal=controller.signal;
  active=(async()=>{
   let proof;
   try{proof=store.onlineLinkProof(operation);}catch{return publish({kind:'review'});}
   const result=await request(proof,{signal});
   if(signal.aborted)return {kind:'stopped'};
   if(result.kind==='approved'){
    let identity;
    try{identity=store.installOnlineLink(result.value);}
    catch{return publish({kind:'review'});}
    try{await onApproved(identity);}catch{return publish({kind:'registered-start-unconfirmed'});}
    return publish({kind:'linked',branchId:identity.branchId});
   }
   return publish({kind:result.kind});
  })().catch(()=>publish({kind:'unavailable'}));
  try{return await active;}finally{active=null;controller=null;}
 }
 function schedule(delay){
  if(!enabled)return;
  if(timer!==null)clearTimeout(timer);
  timer=setTimeout(async()=>{timer=null;const state=await run('poll');
   if(['linked','registered-start-unconfirmed','stopped','review','disabled'].includes(state.kind)){enabled=false;return;}
   schedule(intervalMs);
  },delay);timer.unref?.();
 }
 async function begin(){
  enabled=true;
  const result=await run('begin');
  // A lost or duplicate begin response may mean the request exists. Poll
  // using a fresh proof; never silently create a replacement provisional key.
  if(!['disabled','stopped','linked'].includes(result.kind))schedule(intervalMs);else enabled=false;
  return result;
 }
 function resume(){if(enabled)return;enabled=true;schedule(0);}
 async function stop(){enabled=false;if(timer!==null)clearTimeout(timer);timer=null;controller?.abort();if(active)await active;}
 return Object.freeze({begin,resume,stop,run});
}
module.exports={requestLink,createDesktopLinkFlow};
