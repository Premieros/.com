'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createPilotIssuer}=require('./control-plane/issuer.cjs');
const {createPilotApi}=require('./control-plane/pilot-api.cjs');
const {createProtectedHubStore}=require('./windows-identity.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
const {signMaintenance,verifyMaintenance}=require('./maintenance-proof.cjs');
const {requestMaintenance,createMaintenanceLoop}=require('./desktop-maintenance.cjs');
const ORIGIN='https://pilot.example.test',BASE=1797768000000,HOUR=3600000;
const scope={organizationId:'org_001',branchId:'branch_001',userId:'manager_001'};
const claim=v=>JSON.parse(Buffer.from(v.split('.')[0],'base64url'));
function setup(t,{configured=true,centralEnabled=true,apiEnabled=true}={}){
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'hub-renewal-')),userData=path.join(root,'profile');
 const central=crypto.generateKeyPairSync('ed25519'),pub=central.publicKey.export({type:'spki',format:'der'});
 const pin=crypto.createHash('sha256').update(pub).digest('hex');
 const descriptor={...scope,centralPublicKey:pub.toString('base64url'),...(configured?{renewalOrigin:ORIGIN}:{})};
 const key=crypto.randomBytes(32);
 const protector={
  encrypt(text){const nonce=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,nonce);
   const bytes=Buffer.concat([c.update(text,'utf8'),c.final()]);return Buffer.concat([nonce,c.getAuthTag(),bytes]);},
  decrypt(buffer){const d=crypto.createDecipheriv('aes-256-gcm',key,buffer.subarray(0,12));d.setAuthTag(buffer.subarray(12,28));return Buffer.concat([d.update(buffer.subarray(28)),d.final()]).toString('utf8');}
 };
 let now=BASE,allow=true,fail=false;const checked=[];
 const options={registryPath:path.join(root,'central.sqlite'),signingKey:central.privateKey,now:()=>now,
  authorizeOnline:async(token,branchId)=>token==='manager'&&branchId===scope.branchId?{...scope,pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}:null,
  ...(centralEnabled?{authorizeRegisteredHub:async v=>{checked.push(v);if(fail)throw Error('private database error');return allow;}}:{})};
 let issuer=createPilotIssuer(options);
 const store=createProtectedHubStore({userData,protector,now:()=>now});
 const runtime=createDesktopRuntime({store,userData,port:0,now:()=>now});
 t.after(async()=>{await runtime.stop();issuer.close();fs.rmSync(root,{recursive:true,force:true});});
 const api=()=>createPilotApi({enabled:true,maintenanceEnabled:apiEnabled,origin:ORIGIN,issuer});
 const fetchImpl=async(url,opts)=>{
  assert.equal(url,ORIGIN+'/api/local-hub/v1/hub/maintenance');
  assert.equal(opts.redirect,'error');assert.equal(opts.credentials,'omit');
  assert.equal(opts.headers.authorization,undefined);assert.equal(opts.headers.cookie,undefined);
  return api()(new Request(url,opts));
 };
 async function register(){
  store.initialize(descriptor,pin,configured?ORIGIN:undefined);
  const r=store.registrationRequest();
  let challenge=await issuer.begin('manager',r);
  const pending=await issuer.complete('manager',store.signChallenge(challenge));
  assert.equal(pending.pending,true);
  await issuer.decidePairing('manager',{branchId:scope.branchId,requestId:pending.requestId,fingerprint:pending.fingerprint,decision:'approve'});
  challenge=await issuer.begin('manager',r);
  const enrolled=await issuer.complete('manager',store.signChallenge(challenge));store.installEnrollment(enrolled);return enrolled;
 }
 return {store,runtime,root,userData,central,pin,descriptor,checked,fetchImpl,register,api,issuer:()=>issuer,reopenStore:()=>createProtectedHubStore({userData,protector,now:()=>now}),
  reopenIssuer(){issuer.close();issuer=createPilotIssuer(options);},
  advance(ms){now+=ms;},now:()=>now,deny(){allow=false;},unavailable(){fail=true;},allow(){allow=true;fail=false;}};
}
test('maintenance opt-in needs independently trusted HTTPS origin; existing legacy identity has no automatic endpoint',async t=>{
 const s=setup(t,{configured:false});
 assert.throws(()=>s.store.initialize({...s.descriptor,renewalOrigin:ORIGIN},s.pin),/INVALID_PROVISIONING_DESCRIPTOR/);
 assert.throws(()=>s.store.initialize({...s.descriptor,renewalOrigin:'http://unsafe.test'},s.pin,'http://unsafe.test'),/INVALID_PROVISIONING_DESCRIPTOR/);
 await s.register();assert.equal(s.store.maintenanceRequest(),null);
 const before=s.store.registrationRequest();
 assert.throws(()=>s.store.configureMaintenanceOrigin(ORIGIN,'0'.repeat(64)),/MAINTENANCE_ORIGIN_APPROVAL_REQUIRED/);
 s.store.configureMaintenanceOrigin(ORIGIN,s.pin);
 assert.deepEqual(s.store.registrationRequest(),before);
 assert.equal(s.store.maintenanceRequest().origin,ORIGIN);
 assert.throws(()=>s.store.configureMaintenanceOrigin('https://other.example.test',s.pin),/MAINTENANCE_ORIGIN_CHANGE_REQUIRES_REVIEW/);

});
test('both API and current central authority are separately disabled by default',async t=>{
 const s=setup(t,{centralEnabled:false,apiEnabled:false});await s.register();
 const proof=s.store.maintenanceRequest();
 const disabled=await requestMaintenance(proof,{fetchImpl:s.fetchImpl});assert.equal(disabled.kind,'disabled');
 await assert.rejects(s.issuer().maintenance(proof),/HUB_MAINTENANCE_DISABLED/);
 const res=await s.api()(new Request(ORIGIN+'/api/local-hub/v1/admin/status',{method:'POST',headers:{origin:ORIGIN,'content-type':'application/json'},body:JSON.stringify({branchId:scope.branchId})}));
 assert.equal(res.status,401);
});
test('real issuer + API refresh with only signed protected identity; existing lease unchanged, revocation sequence advanced',async t=>{
 const s=setup(t),before=await s.register(),proof=s.store.maintenanceRequest();
 assert.equal(proof.operation,'refresh');assert.equal(Object.hasOwn(proof,'privateKey'),false);
 const result=await requestMaintenance(proof,{fetchImpl:s.fetchImpl});assert.equal(result.kind,'received');
 assert.equal(result.value.enrollment,before.enrollment);
 assert.equal(claim(result.value.revocations).sequence,claim(before.revocations).sequence+1);
 assert.deepEqual(s.checked[0],{...scope,hubId:before.hubId,fingerprint:claim(before.enrollment).hubKeyFingerprint,epoch:before.epoch,operation:'refresh'});
 assert.equal((await s.runtime.applyAuthority(result.value)).kind,'running');
 assert.equal(s.store.load().hubId,before.hubId);
});
test('invalid key, manipulated proof, another origin, expired timestamp, replay across issuer restart and rate limit',async t=>{
 const s=setup(t),before=await s.register(),proof=s.store.maintenanceRequest();
 assert.throws(()=>verifyMaintenance({...proof,operation:'renew'},s.now()),/INVALID_HUB_MAINTENANCE_PROOF/);
 const other=signMaintenance({...scope,operation:'refresh',origin:ORIGIN,hubId:before.hubId,epoch:before.epoch,privateKey:crypto.generateKeyPairSync('ed25519').privateKey,issuedAt:s.now()});
 await assert.rejects(s.issuer().maintenance(other),/HUB_MAINTENANCE_DENIED/);
 const wrong=await s.api()(new Request(ORIGIN+'/api/local-hub/v1/hub/maintenance',{method:'POST',headers:{origin:ORIGIN,'content-type':'application/json'},body:JSON.stringify({...proof,origin:'https://another.test'})}));
 assert.equal(wrong.status,403);
 await s.issuer().maintenance(proof);s.reopenIssuer();
 await assert.rejects(s.issuer().maintenance(proof),/HUB_MAINTENANCE_REPLAY/);
 await assert.rejects(s.issuer().maintenance(s.store.maintenanceRequest()),/HUB_MAINTENANCE_RATE_LIMIT/);
 s.advance(120001);
 await assert.rejects(s.issuer().maintenance(proof),/INVALID_HUB_MAINTENANCE_PROOF/);
 assert.ok((await s.issuer().maintenance(s.store.maintenanceRequest())).revocations);
});
test('current permission denial and current authority outage cannot renew a lease or leak details',async t=>{
 const s=setup(t),before=await s.register(),proof=s.store.maintenanceRequest();s.deny();
 assert.equal((await requestMaintenance(proof,{fetchImpl:s.fetchImpl})).kind,'denied');
 s.unavailable();assert.equal((await requestMaintenance(proof,{fetchImpl:s.fetchImpl})).kind,'unavailable');
 assert.equal((await s.issuer().status('manager',scope.branchId)).expiresAt,claim(before.enrollment).expiresAt);
 s.allow();assert.equal((await requestMaintenance(s.store.maintenanceRequest(),{fetchImpl:s.fetchImpl})).kind,'received');
});
test('after expiry and lost response, fresh proof retrieves the same renewed lease, without repeat renewal',async t=>{
 const s=setup(t),first=await s.register();
 assert.equal((await s.runtime.start()).kind,'running');
 s.advance(25*HOUR);assert.equal((await s.runtime.start()).kind,'blocked');
 const renew=s.store.maintenanceRequest();assert.equal(renew.operation,'renew');
 const lost=await s.issuer().maintenance(renew);
 assert.equal(lost.hubId,first.hubId);
 s.advance(60000);
 const again=await s.issuer().maintenance(s.store.maintenanceRequest());
 assert.equal(again.enrollment,lost.enrollment);assert.equal(claim(again.revocations).sequence,claim(lost.revocations).sequence+1);
 assert.equal((await s.runtime.applyAuthority(again)).kind,'running');
 assert.equal(s.store.load().hubId,first.hubId);
 assert.equal(s.store.maintenanceRequest().operation,'refresh');
});
test('offline, denied or tampered network response does not replace stored authority or interrupt healthy listener',async t=>{
 const s=setup(t),first=await s.register();const running=await s.runtime.start();
 const states=[],loop=createMaintenanceLoop({store:s.store,applyAuthority:value=>s.runtime.applyAuthority(value),
  onChange:v=>states.push(v.kind),request:async()=>({kind:'unavailable'})});
 assert.equal((await loop.run()).kind,'unavailable');
 assert.equal((await fetch('http://127.0.0.1:'+running.port+'/health')).status,200);
 const invalid=createMaintenanceLoop({store:s.store,applyAuthority:value=>s.runtime.applyAuthority(value),
  request:async()=>({kind:'received',value:{...first,hubId:'fake_hub'}})});
 assert.equal((await invalid.run()).kind,'blocked');
 assert.equal((await fetch('http://127.0.0.1:'+running.port+'/health')).status,200);
 const success=createMaintenanceLoop({store:s.store,applyAuthority:value=>s.runtime.applyAuthority(value),
  request:proof=>requestMaintenance(proof,{fetchImpl:s.fetchImpl})});
 assert.equal((await success.run()).kind,'refreshed');
 assert.deepEqual(states,['unavailable']);
});
test('bounded response and endpoint policy; no redirects or plain HTTP',async t=>{
 const s=setup(t);await s.register();const proof=s.store.maintenanceRequest();
 await assert.rejects(requestMaintenance({...proof,origin:'http://insecure.test'}),/MAINTENANCE_HTTPS_REQUIRED/);
 for(const fetchImpl of [
  async()=>{throw Error('network');},
  async()=>new Response(null,{status:302,headers:{location:'https://another.test'}}),
  async()=>new Response(JSON.stringify({payload:'x'.repeat(270000)}),{headers:{'content-type':'application/json'}}),
  async()=>new Response('{"bad":true}',{headers:{'content-type':'text/plain'}})
 ])assert.equal((await requestMaintenance(proof,{fetchImpl})).kind,'unavailable');
});
test('loop is single-flight; shutdown aborts pending request without applying unconfirmed response',async t=>{
 const s=setup(t);await s.register();let calls=0,applied=0,release;
 const loop=createMaintenanceLoop({store:s.store,applyAuthority:async()=>{applied++;return {kind:'running'};},
  request:async(_proof,{signal})=>{calls++;await new Promise(resolve=>{release=resolve;signal.addEventListener('abort',resolve,{once:true});});return {kind:'received',value:{}};}});
 const a=loop.run(),b=loop.run();assert.equal(calls,1);await loop.stop();await Promise.all([a,b]);assert.equal(applied,0);release?.();
});


test('manager suspends exact hub once; no renewal, new challenge, pairing completion or snapshot after central stop',async t=>{
 const s=setup(t),initial=await s.register();
 const challenge=await s.issuer().begin('manager',s.store.registrationRequest());
 const oldProof=s.store.signChallenge(challenge);
 await assert.rejects(s.issuer().revoke('manager',{branchId:scope.branchId,kind:'hub',targetId:'wrong_hub'}),/HUB_NOT_REGISTERED/);
 await assert.rejects(s.issuer().revoke('not_manager',{branchId:scope.branchId,kind:'hub',targetId:initial.hubId}),/PILOT_ACCESS_DENIED/);
 const input={branchId:scope.branchId,kind:'hub',targetId:initial.hubId};
 assert.deepEqual(await s.issuer().revoke('manager',input),{revoked:true,suspended:true,deliveryPending:true});
 assert.deepEqual(await s.issuer().revoke('manager',input),{revoked:true,suspended:true,deliveryPending:true});
 const status=await s.issuer().status('manager',scope.branchId);
 assert.equal(status.suspended,true);assert.equal(status.suspendedAt,s.now());
 await assert.rejects(s.issuer().begin('manager',s.store.registrationRequest()),/HUB_CENTRALLY_SUSPENDED/);
 await assert.rejects(s.issuer().complete('manager',oldProof),/HUB_CENTRALLY_SUSPENDED/);
 await assert.rejects(s.issuer().refreshRevocations('manager',scope.branchId),/HUB_CENTRALLY_SUSPENDED/);
 s.reopenIssuer();s.unavailable();
 const p=s.store.maintenanceRequest(),received=await requestMaintenance(p,{fetchImpl:s.fetchImpl});
 assert.equal(received.kind,'received');assert.equal(claim(received.value.suspension).hubId,initial.hubId);
 await assert.rejects(s.issuer().maintenance(p),/HUB_MAINTENANCE_REPLAY/);
 s.advance(60000);
 assert.deepEqual(await s.issuer().maintenance(s.store.maintenanceRequest()),received.value);
});
test('signed terminal stop is durable, fences local listener and cannot be undone by an old still-valid lease',async t=>{
 const s=setup(t),initial=await s.register(),running=await s.runtime.start();
 await s.issuer().revoke('manager',{branchId:scope.branchId,kind:'hub',targetId:initial.hubId});
 const result=await s.issuer().maintenance(s.store.maintenanceRequest());
 const [body,sig]=result.suspension.split('.'),bad=Buffer.from(sig,'base64url');bad[0]^=1;
 await assert.rejects(s.runtime.applyAuthority({suspension:body+'.'+bad.toString('base64url')}),/INVALID_CENTRAL_SIGNATURE/);
 assert.equal((await fetch('http://127.0.0.1:'+running.port+'/health')).status,200);
 const cross={...claim(result.suspension),branchId:'other_branch'};
 const buffer=Buffer.from(JSON.stringify(cross));
 await assert.rejects(s.runtime.applyAuthority({suspension:buffer.toString('base64url')+'.'+crypto.sign(null,buffer,s.central.privateKey).toString('base64url')}),/HUB_SUSPENSION_SCOPE_MISMATCH/);
 const loop=createMaintenanceLoop({store:s.store,applyAuthority:value=>s.runtime.applyAuthority(value),request:async()=>({kind:'received',value:result})});
 assert.equal((await loop.run()).kind,'suspended');
 assert.equal((await s.runtime.start()).code,'HUB_CENTRALLY_SUSPENDED');
 const reopened=s.reopenStore();assert.equal(reopened.describe().suspended,true);
 assert.throws(()=>reopened.load(),/HUB_CENTRALLY_SUSPENDED/);
 assert.throws(()=>reopened.installEnrollment(initial),/HUB_CENTRALLY_SUSPENDED/);
 assert.throws(()=>reopened.maintenanceRequest(),/HUB_CENTRALLY_SUSPENDED/);
 assert.equal(reopened.installSuspension(result).suspensionId,claim(result.suspension).suspensionId);
 assert.ok(fs.existsSync(path.join(s.userData,'branch-data','branch-hub.sqlite')));
 await assert.rejects(fetch('http://127.0.0.1:'+running.port+'/health'));
});
test('valid stop fences same process if persisting or closing cannot be confirmed; no misleading success',async t=>{
 const s=setup(t),initial=await s.register();
 await s.issuer().revoke('manager',{branchId:scope.branchId,kind:'hub',targetId:initial.hubId});
 const value=await s.issuer().maintenance(s.store.maintenanceRequest());let guard,closed=0;
 const runtime=createDesktopRuntime({userData:s.userData,now:s.now,store:{...s.store,installSuspension(){throw Error('disk failure');}},
  makeHub:config=>{guard=config.security.isSuspended;return {listen:async()=>({port:1234}),close:async()=>{closed++;}};}});
 assert.equal((await runtime.start()).kind,'running');assert.equal(guard(),false);
 assert.equal((await runtime.applyAuthority(value)).code,'SUSPENSION_PERSISTENCE_UNCONFIRMED');
 assert.equal(guard(),true);assert.equal(closed,1);assert.equal((await runtime.start()).code,'HUB_CENTRALLY_SUSPENDED');
 await runtime.stop();
});
