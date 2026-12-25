'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const {createProtectedHubStore,createWindowsProtector}=require('./windows-identity.cjs');
const {createDesktopRuntime}=require('./desktop-runtime.cjs');
const {createPilotIssuer}=require('./control-plane/issuer.cjs');
const BASE=1797768000000,HOUR=3600000;
const scope={organizationId:'org_001',branchId:'branch_001',userId:'manager_001'};
const sha=data=>crypto.createHash('sha256').update(data).digest('hex');
const envelope=(c,k)=>{const bytes=Buffer.from(JSON.stringify(c));return bytes.toString('base64url')+'.'+crypto.sign(null,bytes,k).toString('base64url');};
// Unit adapter models authenticated encryption, not DPAPI. Real Windows
// safeStorage is exercised in a separate Electron subprocess smoke test.
function labProtector(key=crypto.randomBytes(32)){
 return {
  encrypt(text){const nonce=crypto.randomBytes(12),c=crypto.createCipheriv('aes-256-gcm',key,nonce);
   const body=Buffer.concat([c.update(text,'utf8'),c.final()]);return Buffer.concat([nonce,c.getAuthTag(),body]);},
  decrypt(bytes){const d=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));d.setAuthTag(bytes.subarray(12,28));
   return Buffer.concat([d.update(bytes.subarray(28)),d.final()]).toString('utf8');}
 };
}
function setup(t){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'hub-protected-'));
 const userData=path.join(dir,'profile'),file=path.join(userData,'authority','identity.dpapi');
 const central=crypto.generateKeyPairSync('ed25519'),pub=central.publicKey.export({type:'spki',format:'der'});
 const descriptor={...scope,centralPublicKey:pub.toString('base64url')},pin=sha(pub),protector=labProtector();
 let clock=BASE;
 const make=()=>createProtectedHubStore({userData,protector,now:()=>clock});
 const store=make();
 const issuer=createPilotIssuer({registryPath:path.join(dir,'central.sqlite'),signingKey:central.privateKey,now:()=>clock,
  authorizeOnline:async(session,branchId)=>session==='manager'&&branchId===scope.branchId?{...scope,pilotEnabled:true,canManage:true,permissions:['hub.integrity.read']}:null});
 t.after(()=>{issuer.close();fs.rmSync(dir,{recursive:true,force:true});});
 async function issue(target=store){
  const request=target.registrationRequest();
  let c=await issuer.begin('manager',request);
  let result=await issuer.complete('manager',target.signChallenge(c));
  if(result.pending){
   await issuer.decidePairing('manager',{branchId:scope.branchId,requestId:result.requestId,fingerprint:result.fingerprint,decision:'approve'});
   c=await issuer.begin('manager',request);result=await issuer.complete('manager',target.signChallenge(c));
  }
  return result;
 }
 return {dir,userData,file,central,descriptor,pin,protector,store,make,issuer,issue,advance:ms=>{clock+=ms;},now:()=>clock,
  initialize(){return store.initialize(descriptor,pin);}};
}
test('first provisioning requires an independent matching pin; missing identity cannot silently overwrite old data',t=>{
 const s=setup(t);
 assert.equal(s.store.load(),null);
 assert.throws(()=>s.store.initialize(s.descriptor,'0'.repeat(64)),/CENTRAL_KEY_PIN_MISMATCH/);
 assert.equal(fs.existsSync(s.file),false);
 fs.mkdirSync(path.join(s.userData,'branch-data'),{recursive:true});
 assert.throws(()=>s.initialize(),/PROTECTED_IDENTITY_RECOVERY_REQUIRED/);
 assert.equal(fs.existsSync(s.file),false);
});
test('protected key stays stable across restart; public export contains no private key or token; no duplicate initialization',t=>{
 const s=setup(t),identity=s.initialize();
 assert.equal(s.store.load(),null);
 assert.equal(s.store.registrationRequest().publicKey,identity.publicKey);
 assert.deepEqual(s.make().registrationRequest(),s.store.registrationRequest());
 assert.deepEqual(Object.keys(s.store.registrationRequest()).sort(),['branchId','kind','publicKey']);
 const ciphertext=fs.readFileSync(s.file);
 assert.equal(ciphertext.includes(Buffer.from(scope.branchId)),false);
 assert.equal(ciphertext.includes(Buffer.from('privateKey')),false);
 assert.throws(()=>s.make().initialize(s.descriptor,s.pin),/HUB_IDENTITY_ALREADY_PROVISIONED/);
 assert.throws(()=>createProtectedHubStore({userData:s.userData,protector:labProtector(),now:s.now}).load(),/PROTECTED_IDENTITY_UNREADABLE/);
});
test('challenge must be the exact current branch, org, user, public key and unexpired time',async t=>{
 const s=setup(t);s.initialize();
 const c=await s.issuer.begin('manager',s.store.registrationRequest());
 for(const changed of [{branchId:'branch_002'},{organizationId:'org_002'},{userId:'manager_002'},{publicKey:'other_key'},{expiresAt:s.now()},{expiresAt:s.now()+120001}]){
  assert.throws(()=>s.store.signChallenge({...c,...changed}),/HUB_CHALLENGE_SCOPE_OR_EXPIRY/);
 }
 const proof=s.store.signChallenge(c);
 assert.deepEqual(Object.keys(proof).sort(),['challengeId','proof']);
 const r=await s.issuer.complete('manager',proof);
 assert.equal(r.pending,true);assert.equal(s.store.load(),null);
 assert.throws(()=>s.store.installEnrollment(r),/INVALID_ENROLLMENT_RESPONSE/);
});
test('approved real issuer grant survives restart; renewal, tampering and protected rollback checks',async t=>{
 const s=setup(t);s.initialize();
 const first=await s.issue();s.store.installEnrollment(first);
 const restored=s.make().load();assert.equal(restored.hubId,first.hubId);assert.equal(restored.branchId,scope.branchId);
 assert.throws(()=>s.store.installEnrollment({...first,hubId:'fake_hub'}),/HUB_GRANT_RESPONSE_MISMATCH/);
 const [body,encoded]=first.enrollment.split('.');const bad=Buffer.from(encoded,'base64url');bad[0]^=1;
 const broken=body+'.'+bad.toString('base64url');
 assert.throws(()=>s.store.installEnrollment({...first,enrollment:broken}),/INVALID_CENTRAL_SIGNATURE|INVALID_SIGNED_ENCODING/);
 s.advance(1000);
 const snapshot=await s.issuer.refreshRevocations('manager',scope.branchId);
 const next=s.store.installRevocations({revocations:snapshot});
 assert.equal(next.sequence,2);
 assert.throws(()=>s.make().installEnrollment(first),/PROTECTED_REVOCATION_ROLLBACK/);
 s.advance(-1001);assert.throws(()=>s.make().load(),/PROTECTED_CLOCK_ROLLBACK/);
});
test('expired stored authority cannot boot; same protected key may obtain a fresh signed lease',async t=>{
 const s=setup(t);const identity=s.initialize();
 s.store.installEnrollment(await s.issue());s.advance(9*HOUR);
 assert.throws(()=>s.make().load(),/OFFLINE_AUTH_EXPIRED_OR_NOT_YET_VALID/);
 assert.equal(s.make().registrationRequest().publicKey,identity.publicKey);
 const renewed=await s.issue(s.make());s.make().installEnrollment(renewed);
 assert.equal(s.make().load().hubId,renewed.hubId);
});
test('ciphertext corruption, missing authority folder state, and legacy configuration fail closed',async t=>{
 const s=setup(t);s.initialize();s.store.installEnrollment(await s.issue());
 const bytes=fs.readFileSync(s.file);bytes[bytes.length-1]^=1;fs.writeFileSync(s.file,bytes);
 assert.throws(()=>s.make().load(),/PROTECTED_IDENTITY_UNREADABLE/);
 fs.rmSync(s.file);
 assert.throws(()=>s.initialize(),/PROTECTED_IDENTITY_RECOVERY_REQUIRED/);
});
test('legacy plaintext token file is preserved and never accepted by the desktop runtime',async t=>{
 const s=setup(t);
 fs.mkdirSync(s.userData,{recursive:true});const old=path.join(s.userData,'branch-config.json');
 fs.writeFileSync(old,JSON.stringify({...scope,token:'lab-token-not-for-desktop'.repeat(2)}));
 const runtime=createDesktopRuntime({store:s.store,userData:s.userData,makeHub:()=>assert.fail('must not start')});
 assert.deepEqual(await runtime.start(),{kind:'blocked',code:'PROTECTED_IDENTITY_RECOVERY_REQUIRED'});
 assert.ok(fs.existsSync(old));await runtime.stop();
});
test('runtime starts only signed loopback after confirmed listen; no environment authority fallback; restart preserves identity',async t=>{
 const s=setup(t);
 const runtime=createDesktopRuntime({store:s.store,userData:s.userData,port:0,now:s.now});
 try{
  assert.deepEqual(await runtime.start(),{kind:'unconfigured'});
  assert.equal(fs.existsSync(path.join(s.userData,'branch-data')),false);
  s.initialize();assert.equal((await runtime.start()).kind,'unconfigured');
  s.store.installEnrollment(await s.issue());
  const old=process.env.BRANCH_HUB_TLS_KEY;process.env.BRANCH_HUB_TLS_KEY='not-an-authorized-file';
  try{
   const running=await runtime.start();assert.equal(running.kind,'running');
   const health=await fetch('http://127.0.0.1:'+running.port+'/health');assert.equal(health.status,200);
   const denied=await fetch('http://127.0.0.1:'+running.port+'/api/v1/jobs',{headers:{authorization:'Bearer '+ 'x'.repeat(40)}});
   assert.equal(denied.status,401);
   await runtime.stop();
   assert.equal((await runtime.start()).kind,'running');
   s.advance(9*HOUR);assert.equal((await runtime.start()).kind,'blocked');
  }finally{if(old===undefined)delete process.env.BRANCH_HUB_TLS_KEY;else process.env.BRANCH_HUB_TLS_KEY=old;}
 }finally{await runtime.stop();}
});
test('runtime reports bind failure only, does not claim running; Windows adapter fails closed without DPAPI',async t=>{
 const s=setup(t);s.initialize();s.store.installEnrollment(await s.issue());
 let closed=0;
 const runtime=createDesktopRuntime({store:s.store,userData:s.userData,now:s.now,makeHub:()=>({
  listen:async()=>{const e=Error('address in use');e.code='EADDRINUSE';throw e;},close:async()=>{closed++;}
 })});
 assert.deepEqual(await runtime.start(),{kind:'blocked',code:'LOCAL_PORT_IN_USE'});
 assert.equal(closed,1);
 assert.throws(()=>createWindowsProtector({isEncryptionAvailable:()=>false}),/WINDOWS_DPAPI_UNAVAILABLE/);
});
