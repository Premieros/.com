'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {createHub}=require('./server.cjs');

// One serialized lifecycle in the privileged process. Do not load a desktop
// shared token, use environment overrides, launch a worker with key material,
// or bind LAN until trusted certificate provisioning exists.
function createDesktopRuntime({store,userData,port=3847,onChange=()=>{},now=Date.now,makeHub=createHub,localUiDir=path.join(__dirname,"local-ui")}={}){
 if(!store||!path.isAbsolute(userData))throw Error('INVALID_DESKTOP_RUNTIME_CONFIG');
 let hub=null,timer=null,queue=Promise.resolve(),terminalFence=false;
 const publish=state=>{try{onChange(Object.freeze(state));}catch{/* UI failure must not alter authority */}return state;};
 function serialize(fn){
  const task=queue.then(fn);queue=task.catch(()=>{});return task;
 }
 async function stopCurrent(){
  if(timer!==null){clearTimeout(timer);timer=null;}
  const running=hub;
  if(running){await running.close();if(hub===running)hub=null;}
 }
 async function startCurrent(){
   try{await stopCurrent();}catch{return publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});}
   if(terminalFence)return publish({kind:'blocked',code:'HUB_CENTRALLY_SUSPENDED'});
   let instance;
   try{
    const identity=store.load();
    if(!identity)return publish({kind:'unconfigured'});
    // Signed bootstrap is validated before the SQLite database is opened.
    instance=makeHub({ignoreEnvironment:true,host:'127.0.0.1',port,
     ...(fs.existsSync(localUiDir)?{localUiDir}:{}),
     organizationId:identity.organizationId,branchId:identity.branchId,
     dataDir:path.join(userData,'branch-data'),security:{...identity.security,isSuspended:()=>terminalFence}});
    const addr=await instance.listen();
    hub=instance;
    // Even an idle server is stopped on expiry; each signed request also
    // checks its grant and revocation snapshot in the local verifier.
    const remaining=identity.expiresAt-now();
    if(!Number.isFinite(remaining)||remaining<=0){await stopCurrent();return publish({kind:'blocked',code:'OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID'});}
    timer=setTimeout(()=>{
     void serialize(async()=>{if(hub===instance){await stopCurrent();publish({kind:'blocked',code:'OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID'});}}).catch(()=>publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'}));
    },Math.min(remaining,2147483647));
    timer.unref?.();
    return publish({kind:'running',branchId:identity.branchId,port:addr.port,expiresAt:identity.expiresAt,localUiAvailable:fs.existsSync(localUiDir)});
   }catch(e){
    if(instance){
     // Retain the handle if teardown cannot be confirmed. Never start a
     // replacement listener while an older instance might still serve.
     hub=instance;
     try{await stopCurrent();}catch{return publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});}
    }
    const code=typeof e?.message==='string'&&/^[A-Z0-9_]{3,80}$/.test(e.message)?e.message:
     e?.code==='EADDRINUSE'?'LOCAL_PORT_IN_USE':'LOCAL_START_NOT_CONFIRMED';
    return publish({kind:'blocked',code});
   }
 }
 function start(){return serialize(startCurrent);}
 function applyAuthority(value,snapshotOnly=false){
  return serialize(async()=>{
   if(!snapshotOnly&&Object.hasOwn(value||{},'suspension')){
    store.validateSuspension(value);
    // A valid terminal stop fences every new protected request immediately,
    // including an already-open connection, before disk/teardown operations.
    terminalFence=true;
    let durable=false;
    try{store.installSuspension(value);durable=true;}catch{/* still fence in memory */}
    try{await stopCurrent();}catch{return publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});}
    return publish({kind:'blocked',code:durable?'HUB_CENTRALLY_SUSPENDED':'SUSPENSION_PERSISTENCE_UNCONFIRMED'});
   }
   if(terminalFence)return publish({kind:'blocked',code:'HUB_CENTRALLY_SUSPENDED'});
   // Reject invalid responses before disrupting a working listener. The
   // actual commit then rechecks under serialized lifecycle ownership.
   if(snapshotOnly)store.validateRevocations(value);else store.validateEnrollment(value);
   // Obtain exclusive lifecycle ownership. The store checks signatures and
   // monotonic authority before writing; on rejected input restart old state.
   try{await stopCurrent();}catch{return publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});}
   try{if(snapshotOnly)store.installRevocations(value);else store.installEnrollment(value);}
   catch(e){await startCurrent();throw e;}
   return startCurrent();
  });
 }
 function prepareSuspensionAck(){return serialize(async()=>{
  if(!store.describe()?.suspended)return null;
  terminalFence=true;
  await stopCurrent();
  return store.suspensionAckRequest();
 });}
 function stop(){return serialize(async()=>{await stopCurrent();return publish({kind:'stopped'});});}
 return Object.freeze({start,stop,applyAuthority,prepareSuspensionAck});
}
module.exports={createDesktopRuntime};
