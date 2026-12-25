'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {createHub}=require('./server.cjs');
const {createLanPreview}=require('./lan-preview.cjs');

// One serialized lifecycle in the privileged process. Do not load a desktop
// shared token, use environment overrides, launch a worker with key material,
// or expose LAN without explicit owner opt-in and trusted certificate provisioning.
function createDesktopRuntime({store,userData,port=3847,onChange=()=>{},now=Date.now,makeHub=createHub,lanStore,makeLan=createLanPreview,lanPort=3848,localUiDir=path.join(__dirname,"local-ui"),createNativeDatabase}={}){
 if(!store||!path.isAbsolute(userData)||(createNativeDatabase!==undefined&&typeof createNativeDatabase!=='function'))throw Error('INVALID_DESKTOP_RUNTIME_CONFIG');
 let hub=null,nativeDatabase=null,timer=null,queue=Promise.resolve(),terminalFence=false;
 let identity=null,lan=null,lanChoice=null,lanPublic=null,currentState=null,lanFence=true,lanGeneration=0;
 const publish=state=>{currentState=state;try{onChange(Object.freeze(state));}catch{/* UI failure must not alter authority */}return state;};
 function serialize(fn){
  const task=queue.then(fn);queue=task.catch(()=>{});return task;
 }
 async function stopLanCurrent(){
  lanFence=true;lanGeneration++;lanPublic=null;
  if(lan){const running=lan;await running.close();if(lan===running)lan=null;}
 }
 async function stopCurrent(){
  identity=null; // fence immediately, before closing either listener
  let failure;
  try{await stopLanCurrent();}catch(e){failure=e;}
  if(timer!==null){clearTimeout(timer);timer=null;}
  const running=hub;
  if(running){try{await running.close();if(hub===running)hub=null;}catch(e){failure||=e;}}
  // A prior process may have exited before its dedicated cluster stopped.
  // Recovery needs the protected scope, but never renews or enables a stopped
  // identity. The optional native component's stop verifies its own cluster.
  if(createNativeDatabase&&!nativeDatabase){
   try{
    const previous=store.describe();
    if(previous?.registered===true&&previous.hubId)nativeDatabase=await createNativeDatabase({identity:previous,isAuthorized:()=>false});
   }catch(e){failure||=e;}
  }
  const db=nativeDatabase;
  if(db){try{await db.stop();if(nativeDatabase===db)nativeDatabase=null;}catch(e){failure||=e;}}
  if(failure)throw failure;
 }
 async function startCurrent(){
   try{await stopCurrent();}catch{return publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});}
   if(terminalFence)return publish({kind:'blocked',code:'HUB_CENTRALLY_SUSPENDED'});
   let instance;
   try{
    identity=store.load();
    if(!identity)return publish({kind:'unconfigured'});
    const grant=identity;
    if(createNativeDatabase){
     const authorized=()=>identity===grant&&!terminalFence&&now()<grant.expiresAt;
     if(!authorized())throw Error('OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID');
     nativeDatabase=await createNativeDatabase({identity:grant,isAuthorized:authorized});
     if((await nativeDatabase.start()).kind!=='running'||!authorized())throw Error('NATIVE_PG_START_UNCONFIRMED');
    }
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
    const state={kind:'running',branchId:identity.branchId,port:addr.port,expiresAt:identity.expiresAt,localUiAvailable:fs.existsSync(localUiDir),...(nativeDatabase?{nativeDatabase:'running'}:{})};
    if(lanChoice){
     if(lanChoice.scope!==scope(identity))lanChoice=null;
     else try{state.lan=await openLan(lanChoice.address);}catch{lanChoice=null;state.lanError='LAN_START_NOT_CONFIRMED';}
    }
    return publish(state);
   }catch(e){
    if(instance||nativeDatabase){
     // Retain the handle if teardown cannot be confirmed. Never start a
     // replacement listener while an older instance might still serve.
     if(instance)hub=instance;
     try{await stopCurrent();}catch{return publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});}
    }
    const code=typeof e?.message==='string'&&/^[A-Z0-9_]{3,80}$/.test(e.message)?e.message:
     e?.code==='EADDRINUSE'?'LOCAL_PORT_IN_USE':'LOCAL_START_NOT_CONFIRMED';
    return publish({kind:'blocked',code});
   }
 }
 const scope=x=>JSON.stringify([x.organizationId,x.branchId,x.hubId]);
 async function openLan(address){
  const grant=identity;
  if(!lanStore||!grant||!hub||terminalFence||now()>=grant.expiresAt||!fs.existsSync(localUiDir))
   throw Error('LAN_AUTHORITY_REQUIRED');
  const material=await lanStore.get(grant,address);
  lanFence=false;const generation=++lanGeneration;
  const authorized=()=>generation===lanGeneration&&!lanFence&&identity===grant&&!terminalFence&&now()<grant.expiresAt;
  const instance=makeLan({...material,address,port:lanPort,uiDir:localUiDir,isAuthorized:authorized});
  lan=instance;
  try{
   const info=await instance.listen();
   lanPublic=material.root;
   return info;
  }catch(e){await stopLanCurrent();throw e;}
 }
 function enableLan(address){return serialize(async()=>{
  if(currentState?.kind!=='running'||!identity)throw Error('LAN_AUTHORITY_REQUIRED');
  lanChoice=null;
  try{await stopLanCurrent();}catch{publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});throw Error('LOCAL_STOP_UNCONFIRMED');}
  try{
   const info=await openLan(address);
   lanChoice={address,scope:scope(identity)};
   return publish({...currentState,lan:info,lanError:undefined});
  }catch(e){publish({...currentState,lan:undefined,lanError:'LAN_START_NOT_CONFIRMED'});throw e;}
 });}
 function disableLan(){return serialize(async()=>{
  lanChoice=null;try{await stopLanCurrent();}catch{publish({kind:'blocked',code:'LOCAL_STOP_UNCONFIRMED'});throw Error('LOCAL_STOP_UNCONFIRMED');}
  if(currentState?.kind==='running')return publish({...currentState,lan:undefined,lanError:undefined});
  return currentState;
 });}
 function publicLanCertificate(){
  if(lanFence||!lanPublic||!identity||terminalFence||now()>=identity.expiresAt)throw Error('LAN_AUTHORITY_REQUIRED');
  return lanPublic;
 }
 function start(){return serialize(startCurrent);}
 function applyAuthority(value,snapshotOnly=false){
  return serialize(async()=>{
   if(!snapshotOnly&&Object.hasOwn(value||{},'suspension')){
    store.validateSuspension(value);
    // A valid terminal stop fences every new protected request immediately,
    // including an already-open connection, before disk/teardown operations.
    terminalFence=true;lanChoice=null;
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
 function stop(){return serialize(async()=>{lanChoice=null;await stopCurrent();return publish({kind:'stopped'});});}
 return Object.freeze({start,stop,applyAuthority,prepareSuspensionAck,enableLan,disableLan,publicLanCertificate});
}
module.exports={createDesktopRuntime};
