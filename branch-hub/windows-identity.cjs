'use strict';
// Main-process/authorized provisioning code only. Never expose this store to
// a renderer or LAN caller. The protected authority file is separate from
// SQLite backups. DPAPI is per Windows profile, not hardware attestation.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {validateHubBootstrap,validateHubSuspension}=require('./hub-security.cjs');
const {httpsOrigin,signMaintenance}=require('./maintenance-proof.cjs');
const MAX_FILE=256*1024;
const FORMAT=1;
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{3,80}$/.test(v);
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const sha=v=>crypto.createHash('sha256').update(v).digest('hex');
const fingerprint=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const fail=code=>{throw Error(code);};
const exact=(o,fields)=>o&&typeof o==='object'&&!Array.isArray(o)&&
 Object.keys(o).length===fields.length&&fields.every(f=>Object.hasOwn(o,f));

function canonicalKey(encoded,type) {
 try{
  if(typeof encoded!=='string'||encoded.length>512||!/^[A-Za-z0-9_-]+$/.test(encoded))fail('INVALID_IDENTITY_KEY');
  const raw=Buffer.from(encoded,'base64url');
  if(raw.toString('base64url')!==encoded)fail('INVALID_IDENTITY_KEY');
  const key=type==='spki'?crypto.createPublicKey({key:raw,type,format:'der'}):
   crypto.createPrivateKey({key:raw,type,format:'der'});
  if(key.asymmetricKeyType!=='ed25519'||!key.export({type,format:'der'}).equals(raw))fail('INVALID_IDENTITY_KEY');
  return key;
 }catch{fail('INVALID_IDENTITY_KEY');}
}
function publicDer(key){return crypto.createPublicKey(key).export({type:'spki',format:'der'});}
function validateDescriptor(value,expectedIssuerFingerprint,expectedOrigin){
 const base=['organizationId','branchId','userId','centralPublicKey'];
 const hasOrigin=Object.hasOwn(value||{},'renewalOrigin');
 if(!(hasOrigin?exact(value,[...base,'renewalOrigin'])&&httpsOrigin(value.renewalOrigin)&&value.renewalOrigin===expectedOrigin:exact(value,base)&&expectedOrigin===undefined)||
    !id(value.organizationId)||!id(value.branchId)||!id(value.userId)||!fingerprint(expectedIssuerFingerprint))
  fail('INVALID_PROVISIONING_DESCRIPTOR');
 const central=canonicalKey(value.centralPublicKey,'spki');
 if(sha(central.export({type:'spki',format:'der'}))!==expectedIssuerFingerprint)fail('CENTRAL_KEY_PIN_MISMATCH');
 return Object.freeze({...value});
}
function createWindowsProtector(safeStorage){
 function available(){
  if(process.platform!=='win32'||!safeStorage||safeStorage.isEncryptionAvailable()!==true)
   fail('WINDOWS_DPAPI_UNAVAILABLE');
 }
 available();
 return Object.freeze({
  encrypt(text){available();try{return safeStorage.encryptString(text);}catch{fail('WINDOWS_DPAPI_ENCRYPT_FAILED');}},
  decrypt(bytes){available();try{return safeStorage.decryptString(bytes);}catch{fail('WINDOWS_DPAPI_DECRYPT_FAILED');}}
 });
}
function boundedRead(file,max=MAX_FILE){
 const info=fs.lstatSync(file);
 if(!info.isFile()||info.isSymbolicLink()||info.size<1||info.size>max)fail('INVALID_PROTECTED_FILE');
 const buffer=fs.readFileSync(file);
 if(buffer.length<1||buffer.length>max)fail('INVALID_PROTECTED_FILE');
 return buffer;
}
function pathExists(file){
 try{fs.lstatSync(file);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
}
function safeDirectory(dir){
 fs.mkdirSync(dir,{recursive:true,mode:0o700});
 const stat=fs.lstatSync(dir);
 if(!stat.isDirectory()||stat.isSymbolicLink())fail('INVALID_AUTHORITY_DIRECTORY');
}
function atomicWrite(file,data,first){
 const dir=path.dirname(file);
 safeDirectory(dir);
 const tmp=path.join(dir,'.authority-'+crypto.randomUUID()+'.tmp');
 let fd;
 try{
  fd=fs.openSync(tmp,'wx',0o600);
  fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
  if(first){
   // Atomic no-replace creation, including two attempts with the same profile.
   // A filesystem without hard links fails closed rather than replacing a key.
   fs.linkSync(tmp,file);fs.unlinkSync(tmp);
  }else{
   if(!pathExists(file)||!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())fail('PROTECTED_IDENTITY_MISSING_OR_UNSAFE');
   fs.renameSync(tmp,file);
  }
 }catch(e){if(fd!==undefined)try{fs.closeSync(fd);}catch{};try{fs.rmSync(tmp,{force:true});}catch{};throw e;}
}
function createProtectedHubStore({userData,protector,now=Date.now}={}){
 if(typeof userData!=='string'||!path.isAbsolute(userData)||!protector||typeof protector.encrypt!=='function'||typeof protector.decrypt!=='function')
  fail('INVALID_PROTECTED_STORE_CONFIG');
 const dir=path.join(userData,'authority');
 const file=path.join(dir,'identity.dpapi');
 const dbDir=path.join(userData,'branch-data');
 const legacy=path.join(userData,'branch-config.json');
 function clock(){const t=now();if(!integer(t))fail('INVALID_HUB_CLOCK');return t;}
 function write(state,first=false){
  const ciphertext=protector.encrypt(JSON.stringify(state));
  if(!Buffer.isBuffer(ciphertext)||ciphertext.length<1||ciphertext.length>MAX_FILE)fail('INVALID_PROTECTED_CIPHERTEXT');
  atomicWrite(file,ciphertext,first);
 }
 function stored({required=true}={}){
  if(!pathExists(file)){
   // Never silently replace a missing protected identity next to data or a
   // prior plaintext configuration. Keep all old evidence intact.
   if(pathExists(dbDir)||pathExists(legacy)||pathExists(dir))fail('PROTECTED_IDENTITY_RECOVERY_REQUIRED');
   if(required)fail('HUB_IDENTITY_NOT_PROVISIONED');
   return null;
  }
  if(pathExists(legacy))fail('LEGACY_CONFIGURATION_REVIEW_REQUIRED');
  const stat=fs.lstatSync(dir);
  if(!stat.isDirectory()||stat.isSymbolicLink())fail('INVALID_AUTHORITY_DIRECTORY');
  let s;
  try{s=JSON.parse(protector.decrypt(boundedRead(file)));}catch{fail('PROTECTED_IDENTITY_UNREADABLE');}
  const fields=['format','descriptor','pin','privateKey','clockHighWater','authority'];
  if(!(Object.hasOwn(s||{},'suspension')?exact(s,[...fields,'suspension']):exact(s,fields))||s.format!==FORMAT||!integer(s.clockHighWater))
   fail('INVALID_PROTECTED_IDENTITY');
  const descriptor=validateDescriptor(s.descriptor,s.pin,s.descriptor?.renewalOrigin);
  const key=canonicalKey(s.privateKey,'pkcs8');
  let old;
  if(s.authority!==null){
   if(!exact(s.authority,['enrollment','revocations','verifiedAt'])||!integer(s.authority.verifiedAt)||s.authority.verifiedAt>s.clockHighWater)
    fail('INVALID_PROTECTED_AUTHORITY');
   // Historical validation permits an expired lease to be renewed. It must
   // still be authentic, bound to the same keys and valid when saved.
   old=verify(s,key,s.authority,()=>s.authority.verifiedAt);
  }
  let stopped;
  if(Object.hasOwn(s,'suspension')){
   if(!old||!exact(s.suspension,['envelope','verifiedAt'])||!integer(s.suspension.verifiedAt)||s.suspension.verifiedAt>s.clockHighWater)
    fail('INVALID_PROTECTED_SUSPENSION');
   stopped=validateHubSuspension(s.suspension.envelope,canonicalKey(descriptor.centralPublicKey,'spki'),old.enrollment,s.suspension.verifiedAt);
  }
  const t=clock();
  if(t<s.clockHighWater)fail('PROTECTED_CLOCK_ROLLBACK');
  return {s,descriptor,key,old,t,stopped};
 }
 function verify(s,key,authority,time){
  const trustedPublicKey=canonicalKey(s.descriptor.centralPublicKey,'spki');
  const security={trustedPublicKey,hubPrivateKey:key,enrollment:authority.enrollment,revocations:authority.revocations,now:time};
  const proof=validateHubBootstrap(security,s.descriptor);
  if(proof.snapshot.issuedAt<proof.enrollment.issuedAt||proof.snapshot.expiresAt>proof.enrollment.expiresAt)
   fail('PROTECTED_SNAPSHOT_LEASE_MISMATCH');
  return {...proof,security};
 }
 function displayIdentity(x){
  const pub=publicDer(x.key);
  return Object.freeze({organizationId:x.descriptor.organizationId,branchId:x.descriptor.branchId,userId:x.descriptor.userId,
   issuerFingerprint:x.s.pin,hubFingerprint:sha(pub),publicKey:pub.toString('base64url')});
 }
 function initialize(descriptor,expectedIssuerFingerprint,expectedOrigin){
  if(stored({required:false}))fail('HUB_IDENTITY_ALREADY_PROVISIONED');
  const verified=validateDescriptor(descriptor,expectedIssuerFingerprint,expectedOrigin);
  const {privateKey}=crypto.generateKeyPairSync('ed25519');
  const state={format:FORMAT,descriptor:verified,pin:expectedIssuerFingerprint,
   privateKey:privateKey.export({type:'pkcs8',format:'der'}).toString('base64url'),clockHighWater:clock(),authority:null};
  write(state,true);
  return displayIdentity({s:state,descriptor:verified,key:privateKey});
 }
 function describe(){
  const x=stored({required:false});
  if(!x)return null;
  return {...displayIdentity(x),registered:!!x.old,suspended:!!x.stopped,expiresAt:x.old?.enrollment.expiresAt??null,
   snapshotExpiresAt:x.old?.snapshot.expiresAt??null};
 }
 function registrationRequest(){
  const x=stored();
  if(x.stopped)fail('HUB_CENTRALLY_SUSPENDED');
  const identity=displayIdentity(x);
  return {kind:'hub',branchId:identity.branchId,publicKey:identity.publicKey};
 }
 function signChallenge(c){
  const x=stored(),identity=displayIdentity(x);
  if(x.stopped)fail('HUB_CENTRALLY_SUSPENDED');
  if(!exact(c,['kind','id','organizationId','branchId','userId','publicKey','expiresAt'])||c.kind!=='hub'||!id(c.id)||
    c.organizationId!==identity.organizationId||c.branchId!==identity.branchId||c.userId!==identity.userId||c.publicKey!==identity.publicKey||
    !integer(c.expiresAt)||c.expiresAt<=x.t||c.expiresAt-x.t>120000)fail('HUB_CHALLENGE_SCOPE_OR_EXPIRY');
  // Same wire bytes as the control-plane challenge contract. No import of the
  // central issuer or its private signing material into the Windows package.
  const bytes=Buffer.from(JSON.stringify(['premier-central-enrollment-v1',c.kind,c.id,c.organizationId,c.branchId,c.userId,c.publicKey,c.expiresAt]));
  write({...x.s,clockHighWater:x.t});
  return {challengeId:c.id,proof:crypto.sign(null,bytes,x.key).toString('base64url')};
 }
 function commit(authority,expected,preview=false){
  const x=stored();
  if(x.stopped)fail('HUB_CENTRALLY_SUSPENDED');
  const next=verify(x.s,x.key,authority,()=>x.t);
  if(expected&&(expected.hubId!==next.enrollment.hubId||expected.epoch!==next.enrollment.epoch))fail('HUB_GRANT_RESPONSE_MISMATCH');
  if(x.old){
   const prior=x.old;
   if(prior.enrollment.hubId!==next.enrollment.hubId||prior.enrollment.hubKeyFingerprint!==next.enrollment.hubKeyFingerprint||
      prior.enrollment.epoch>next.enrollment.epoch||prior.enrollment.issuedAt>next.enrollment.issuedAt||
      prior.enrollment.expiresAt>next.enrollment.expiresAt)fail('PROTECTED_ENROLLMENT_ROLLBACK');
   if(prior.enrollment.epoch===next.enrollment.epoch&&
     (prior.snapshot.sequence>next.snapshot.sequence||
       (prior.snapshot.sequence===next.snapshot.sequence&&x.s.authority.revocations!==authority.revocations)||
       prior.snapshot.issuedAt>next.snapshot.issuedAt))fail('PROTECTED_REVOCATION_ROLLBACK');
  }
  const nextState={...x.s,clockHighWater:x.t,authority:{...authority,verifiedAt:x.t}};
  if(!preview)write(nextState);
  return {registered:true,hubId:next.enrollment.hubId,epoch:next.enrollment.epoch,expiresAt:next.enrollment.expiresAt,
   snapshotExpiresAt:next.snapshot.expiresAt,sequence:next.snapshot.sequence};
 }
 function installEnrollment(result,preview=false){
  if(!exact(result,['hubId','epoch','enrollment','revocations'])||!id(result.hubId)||!integer(result.epoch))fail('INVALID_ENROLLMENT_RESPONSE');
  return commit({enrollment:result.enrollment,revocations:result.revocations},result,preview);
 }
 function installRevocations(result,preview=false){
  if(!exact(result,['revocations']))fail('INVALID_REVOCATION_RESPONSE');
  const x=stored();
  if(!x.s.authority)fail('SIGNED_ENROLLMENT_REQUIRED');
  return commit({enrollment:x.s.authority.enrollment,revocations:result.revocations},undefined,preview);
 }
 // Only the protected registered identity may create maintenance requests.
 // An expired signed lease can request renewal; it cannot start local service.
 function configureMaintenanceOrigin(origin,expectedIssuerFingerprint){
  const x=stored();
  if(x.stopped)fail('HUB_CENTRALLY_SUSPENDED');
  if(x.s.pin!==expectedIssuerFingerprint||!httpsOrigin(origin))fail('MAINTENANCE_ORIGIN_APPROVAL_REQUIRED');
  if(x.descriptor.renewalOrigin&&x.descriptor.renewalOrigin!==origin)fail('MAINTENANCE_ORIGIN_CHANGE_REQUIRES_REVIEW');
  if(!x.descriptor.renewalOrigin){
   const descriptor=validateDescriptor({...x.descriptor,renewalOrigin:origin},expectedIssuerFingerprint,origin);
   write({...x.s,descriptor,clockHighWater:x.t});
  }
  return {origin,hubFingerprint:displayIdentity(x).hubFingerprint};
 }
 function maintenanceRequest(){
  const x=stored({required:false});
  if(x?.stopped)fail('HUB_CENTRALLY_SUSPENDED');
  if(!x?.old||!x.descriptor.renewalOrigin)return null;
  const e=x.old.enrollment;
  const operation=e.expiresAt-x.t<=3600000?'renew':'refresh';
  write({...x.s,clockHighWater:x.t});
  return signMaintenance({operation,origin:x.descriptor.renewalOrigin,organizationId:x.descriptor.organizationId,
   branchId:x.descriptor.branchId,hubId:e.hubId,epoch:e.epoch,privateKey:x.key,issuedAt:x.t});
 }
 function installSuspension(result,preview=false){
  if(!exact(result,['suspension']))fail('INVALID_HUB_SUSPENSION_RESPONSE');
  const x=stored();
  if(!x.old)fail('SIGNED_ENROLLMENT_REQUIRED');
  const stop=validateHubSuspension(result.suspension,canonicalKey(x.descriptor.centralPublicKey,'spki'),x.old.enrollment,x.t);
  if(x.stopped&&x.s.suspension.envelope!==result.suspension)fail('PROTECTED_SUSPENSION_CONFLICT');
  if(!preview&&!x.stopped)write({...x.s,clockHighWater:x.t,suspension:{envelope:result.suspension,verifiedAt:x.t}});
  return stop;
 }
 function load(){
  const x=stored({required:false});
  if(x?.stopped)fail('HUB_CENTRALLY_SUSPENDED');
  if(!x||!x.s.authority)return null;
  if(pathExists(dbDir)){
   const dataStat=fs.lstatSync(dbDir);
   if(!dataStat.isDirectory()||dataStat.isSymbolicLink())fail('INVALID_BRANCH_DATA_DIRECTORY');
   for(const name of ['branch-hub.sqlite','branch-hub.sqlite-wal','branch-hub.sqlite-shm']){
    const item=path.join(dbDir,name);
    if(pathExists(item)&&(!fs.lstatSync(item).isFile()||fs.lstatSync(item).isSymbolicLink()))fail('INVALID_BRANCH_DATA_FILE');
   }
  }
  const verified=verify(x.s,x.key,x.s.authority,clock);
  // Advance protected clock high-water before starting the service. If the
  // file cannot be persisted, do not open the database or bind a socket.
  write({...x.s,clockHighWater:x.t});
  return Object.freeze({organizationId:x.descriptor.organizationId,branchId:x.descriptor.branchId,
   security:verified.security,hubId:verified.enrollment.hubId,epoch:verified.enrollment.epoch,
   expiresAt:Math.min(verified.enrollment.expiresAt,verified.snapshot.expiresAt)});
 }
 return Object.freeze({initialize,describe,registrationRequest,signChallenge,configureMaintenanceOrigin,maintenanceRequest,installSuspension,validateSuspension:result=>installSuspension(result,true),installEnrollment,installRevocations,validateEnrollment:result=>installEnrollment(result,true),validateRevocations:result=>installRevocations(result,true),load});
}
module.exports={createProtectedHubStore,createWindowsProtector,validateDescriptor,boundedRead};
